// Run with: node tests/run_tests.mjs   (Node 20+; uses only synthetic fixtures)
import fs from 'fs'; import path from 'path'; import { createRequire } from 'module'; import vm from 'vm';
const here = path.dirname(new URL(import.meta.url).pathname);
const ES3 = createRequire(import.meta.url)(path.join(here, '..', 'es3.js'));
const ctx = { window: {} }; vm.runInNewContext(fs.readFileSync(path.join(here, '..', 'catalogue.js'), 'utf8'), ctx);
const CAT = ctx.window.PHASMO_CATALOGUE;
let pass = 0, fail = 0;
const t = async (name, fn) => { try { await fn(); pass++; console.log('  ok  ', name); } catch (e) { fail++; console.log('  FAIL', name, '—', e.message); } };
const assert = (c, m) => { if (!c) throw new Error(m || 'assertion failed'); };
const rd = f => new Uint8Array(fs.readFileSync(path.join(here, 'fixtures', f)));

const enc = rd('synthetic_save.encrypted.txt'), plain = rd('synthetic_save.plain.txt');

await t('detects encrypted vs plaintext', () => { assert(!ES3.isPlaintext(enc)); assert(ES3.isPlaintext(plain)); });
await t('decrypts fixture to expected plaintext', async () => assert(ES3.bytesEqual(await ES3.decrypt(enc), plain)));
await t('encrypt → decrypt round trip with fixed IV is byte-identical to fixture', async () =>
  assert(ES3.bytesEqual(await ES3.encrypt(plain, enc.slice(0, 16)), enc)));
await t('parses outfit, ownership, negative low key (bit 31)', async () => {
  const s = await ES3.load(enc);
  assert(s.info.entries.length === 10, 'entries'); assert(s.info.owned.size === 4, 'owned');
  assert(s.info.entries.some(e => e.bit === 31 && e.low === -2147483648), 'bit31');
  assert(s.info.format === 'es3' && s.info.newline === '\r\n');
});
await t('no-op rewrite is byte-identical', async () => {
  const s = await ES3.load(enc);
  assert(ES3.applyOutfit(s.text, s.info, ES3.slotsFromInfo(s.info)) === s.text);
});
await t('edit hair + add hat + remove slot; everything else preserved', async () => {
  const s = await ES3.load(enc); const slots = ES3.slotsFromInfo(s.info);
  slots.set(2, { guid: 'f26b27cf-b356-4736-8a3a-1a93ccd5fc01', mat: 1 });
  slots.set(25, { guid: '6215e471-51df-463f-afe7-c8a27685128d', mat: 3 });
  slots.delete(3);
  const out = await ES3.build(s, slots);
  const back = await ES3.load(out.bytes); const g = ES3.slotsFromInfo(back.info);
  assert(g.get(2).guid.startsWith('f26b27cf') && g.get(2).mat === 1); assert(g.get(25).mat === 3); assert(!g.has(3));
  assert(g.get(33).guid === 'e0f3e4f1-0000-4000-8000-000000000002', 'unknown GUID preserved');
  for (const k of ['"PlayersMoney"', '"PlayerWardrobe"', '"recentPlayerNames"', '"ghostKills"', '"playedMaps"'])
    assert(back.text.slice(back.text.indexOf(k), back.text.indexOf(k) + 200) === s.text.slice(s.text.indexOf(k), s.text.indexOf(k) + 200), k);
  assert(back.text.slice(0, back.info.start) === s.text.slice(0, s.info.start));
  assert(back.text.slice(back.info.end + 1) === s.text.slice(s.info.end + 1));
});
await t('bit/key conversion matches saves', () => {
  for (const [bit, lo, hi] of [[0, 1, 0], [2, 4, 0], [31, -2147483648, 0], [32, 0, 1], [34, 0, 4]]) {
    const k = ES3.bitToKey(bit); assert(k.low === lo && k.high === hi, 'key ' + bit); assert(ES3.keyToBit(lo, hi) === bit, 'bit ' + bit);
  }
});
await t('JSON (editor-exported) format: no-op identical and editable', async () => {
  const s = await ES3.load(plain); const text = s.text;
  const obj = {}; for (const e of s.info.entries) obj['\u0000ES3OBJKEY:' + JSON.stringify({ low: e.low, high: e.high })] = { guid: { value: e.guid }, materialOption: e.mat };
  const json = JSON.stringify({ LocalPlayerOutfit: { __type: 'PlayerOutfit,Assembly-CSharp', value: { Items: obj, legacyColour: 0 } } }, null, 2);
  const j = await ES3.load(ES3.textToBytes(json));
  assert(j.info.format === 'json');
  assert(ES3.applyOutfit(j.text, j.info, ES3.slotsFromInfo(j.info)) === json, 'noop');
  const sl = ES3.slotsFromInfo(j.info); sl.set(2, { guid: 'f26b27cf-b356-4736-8a3a-1a93ccd5fc01', mat: 0 });
  const out = await ES3.build(j, sl, { encrypt: false }); JSON.parse(out.text);
});
await t('refuses unknown outfit structure', async () => {
  const s = await ES3.load(plain); const bad = s.text.replace('"materialOption" : 0', '"materialOption" : 0, "extra" : 1');
  let threw = false; try { ES3.parseSave(bad); } catch { threw = true; } assert(threw);
});
await t('rejects invalid GUID / material', async () => {
  const s = await ES3.load(plain); const sl = ES3.slotsFromInfo(s.info); sl.set(2, { guid: 'nope', mat: 0 });
  let threw = false; try { await ES3.build(s, sl); } catch { threw = true; } assert(threw);
});
await t('catalogue: every item has a known slot and unique GUID per slot', () => {
  const seen = new Set();
  for (const it of CAT.items) { for (const s of it.slots) { assert(CAT.slots[s], 'slot ' + s); const k = s + it.guid; assert(!seen.has(k), 'dup ' + it.name); seen.add(k); } }
  assert(CAT.items.length > 100);
});
await t('fixtures contain no real-looking platform IDs', () => {
  const s = new TextDecoder().decode(plain); assert(!/7656119\d{10}/.test(s));
});

// ---------------- Build 2: hair colour regression (derived from the in-game reference saves) ----------------
// Confirmed finding: the five reference saves differ ONLY in the hair entry's materialOption
// (0 Black, 1 Blonde, 2 Brown, 3 Red/Ginger, 4 White/Grey); hairstyle GUID and all other bytes are identical.
const GRACE_HAIR = 'f26b27cf-b356-4736-8a3a-1a93ccd5fc01', MEG_HAIR = '747cc876-7d54-4e6b-bedb-e21575ff97ba';
const MEG = 'fd72acb7-ae70-415a-898b-af13a09d4c27';
const COLOURS = ['Black', 'Blonde', 'Brown', 'Ginger', 'Grey'];
await t('catalogue hair colour order matches the reference saves for every hairstyle', () => {
  const hair = CAT.items.filter(i => i.slots.includes(2));
  assert(hair.length === 12, 'hairstyles');
  for (const h of hair) assert(JSON.stringify(h.options.map(o => o.label)) === JSON.stringify(COLOURS), h.name + ': ' + h.options.map(o => o.label));
});
await t('each colour changes exactly the hair materialOption and nothing else', async () => {
  const s = await ES3.load(enc);
  for (let k = 0; k < 5; k++) {
    const sl = ES3.slotsFromInfo(s.info); sl.set(2, { guid: sl.get(2).guid, mat: k });
    const out = await ES3.build(s, sl, { encrypt: false });
    const a = s.text.split('\n'), b = out.text.split('\n'); assert(a.length === b.length, 'line count');
    const diff = a.map((l, i) => l === b[i] ? null : [l, b[i]]).filter(Boolean);
    const expect = s.info.entries.find(e => e.bit === 2).mat === k ? 0 : 1;
    assert(diff.length === expect, `colour ${k}: ${diff.length} lines changed`);
    if (expect) assert(/"materialOption" : \d+/.test(diff[0][1]) && diff[0][1].trim() === `"materialOption" : ${k}`, 'only materialOption, as integer');
  }
});
await t('cross-character: Meg + Grace hairstyle in every colour survives export and reimport', async () => {
  const s = await ES3.load(enc);
  for (let k = 0; k < 5; k++) {
    const sl = ES3.slotsFromInfo(s.info); sl.set(0, { guid: MEG, mat: 0 }); sl.set(2, { guid: GRACE_HAIR, mat: k });
    const back = await ES3.load((await ES3.build(s, sl)).bytes); const g = ES3.slotsFromInfo(back.info);
    assert(g.get(0).guid === MEG && g.get(2).guid === GRACE_HAIR && g.get(2).mat === k, 'colour ' + k);
    assert(typeof g.get(2).mat === 'number');
  }
});
await t('material index serialises as a bare integer in both formats', async () => {
  const s = await ES3.load(enc); const sl = ES3.slotsFromInfo(s.info); sl.set(2, { guid: GRACE_HAIR, mat: 3 });
  const out = await ES3.build(s, sl, { encrypt: false });
  assert(/"value" : "f26b27cf[^"]*"\r\n\t+},\r\n\t+"materialOption" : 3\r\n/.test(out.text), 'es3 format');
  let threw = false; try { sl.set(2, { guid: GRACE_HAIR, mat: '3' }); await ES3.build(s, sl); } catch { threw = true; } assert(threw, 'string index rejected');
});
await t('changing colours repeatedly is idempotent (no drift, no extra entries)', async () => {
  let s = await ES3.load(enc); const n = s.info.entries.length;
  for (const k of [4, 1, 3, 0, 2, 2]) { const sl = ES3.slotsFromInfo(s.info); sl.set(2, { guid: MEG_HAIR, mat: k }); s = await ES3.load((await ES3.build(s, sl)).bytes); }
  assert(s.info.entries.length === n && ES3.slotsFromInfo(s.info).get(2).mat === 2);
});
console.log(`\n${pass} passed, ${fail} failed`); process.exit(fail ? 1 : 0);
