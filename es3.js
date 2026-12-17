/*
 * es3.js — Phasmophobia save handling (Easy Save 3), independent implementation.
 * Runs entirely locally (browser or Node 20+). No network access.
 *
 * Encryption: ES3 default scheme. File = IV (16 bytes) + AES-128-CBC ciphertext (PKCS#7).
 * Key = PBKDF2-HMAC-SHA1(password, salt = IV, 100 iterations, 16 bytes).
 *
 * Editing: only the text of LocalPlayerOutfit.value.Items is regenerated. Every other
 * byte of the decrypted save is carried over untouched, so unknown fields, ownership,
 * money, progression and statistics are preserved exactly.
 */
(function (root) {
  'use strict';
  const PASSWORD = 't36gref9u84y7f43g';
  const subtle = (root.crypto || globalThis.crypto).subtle;
  const te = new TextEncoder();

  // ---------- crypto ----------
  async function deriveKey(iv) {
    const base = await subtle.importKey('raw', te.encode(PASSWORD), 'PBKDF2', false, ['deriveKey']);
    return subtle.deriveKey({ name: 'PBKDF2', salt: iv, iterations: 100, hash: 'SHA-1' },
      base, { name: 'AES-CBC', length: 128 }, false, ['encrypt', 'decrypt']);
  }
  function isPlaintext(bytes) {
    let i = 0;
    if (bytes[0] === 0xef && bytes[1] === 0xbb && bytes[2] === 0xbf) i = 3;
    while (i < bytes.length && (bytes[i] === 0x20 || bytes[i] === 0x09 || bytes[i] === 0x0d || bytes[i] === 0x0a)) i++;
    return bytes[i] === 0x7b; // '{'
  }
  async function decrypt(bytes) {
    if (bytes.length < 32 || (bytes.length - 16) % 16) throw new Error('This does not look like an encrypted Phasmophobia save (unexpected size).');
    const iv = bytes.slice(0, 16);
    try {
      const key = await deriveKey(iv);
      return new Uint8Array(await subtle.decrypt({ name: 'AES-CBC', iv }, key, bytes.slice(16)));
    } catch (e) {
      throw new Error('Decryption failed — the file is not a Phasmophobia save or is damaged.');
    }
  }
  async function encrypt(plain, iv) {
    iv = iv || (root.crypto || globalThis.crypto).getRandomValues(new Uint8Array(16));
    const key = await deriveKey(iv);
    const ct = new Uint8Array(await subtle.encrypt({ name: 'AES-CBC', iv }, key, plain));
    const out = new Uint8Array(16 + ct.length); out.set(iv); out.set(ct, 16);
    return out;
  }
  // Lossless bytes <-> string (BOM kept as a character so it round-trips).
  function bytesToText(b) { return new TextDecoder('utf-8', { fatal: true, ignoreBOM: true }).decode(b); }
  function textToBytes(t) { return te.encode(t); }
  function bytesEqual(a, b) { if (a.length !== b.length) return false; for (let i = 0; i < a.length; i++) if (a[i] !== b[i]) return false; return true; }

  // ---------- slots ----------
  function bitToKey(bit) {
    if (bit < 32) return { low: (2 ** bit) | 0, high: 0 };
    return { low: 0, high: (2 ** (bit - 32)) | 0 };
  }
  function keyToBit(low, high) {
    const mask = (BigInt(low) & 0xffffffffn) | (BigInt(high) << 32n);
    if (mask === 0n || (mask & (mask - 1n)) !== 0n) return null;
    return mask.toString(2).length - 1;
  }

  // ---------- text helpers ----------
  function matchBrace(t, open) {
    let depth = 0, inStr = false;
    for (let i = open; i < t.length; i++) {
      const c = t[i];
      if (inStr) { if (c === '\\') i++; else if (c === '"') inStr = false; continue; }
      if (c === '"') inStr = true;
      else if (c === '{' || c === '[') depth++;
      else if (c === '}' || c === ']') { depth--; if (depth === 0) return i; }
    }
    throw new Error('Unbalanced braces in save file.');
  }
  function lineIndent(t, pos) { const s = t.lastIndexOf('\n', pos) + 1; return t.slice(s, pos).match(/^[ \t]*/)[0]; }

  const ENTRY_RE = /\{\s*"low"\s*:\s*(-?\d+)\s*,\s*"high"\s*:\s*(-?\d+)\s*\}\s*:\s*\{\s*"guid"\s*:\s*\{\s*"value"\s*:\s*"([^"]*)"\s*\}\s*,\s*"materialOption"\s*:\s*(-?\d+)\s*\}/g;

  // ---------- parse ----------
  function parseSave(text) {
    const k = text.indexOf('"LocalPlayerOutfit"');
    if (k < 0) throw new Error('No LocalPlayerOutfit found — open the character customisation menu in-game once, then try again.');
    const it = text.indexOf('"Items"', k);
    if (it < 0) throw new Error('LocalPlayerOutfit has no Items list.');
    const start = text.indexOf('{', it), end = matchBrace(text, start);
    const region = text.slice(start, end + 1);
    const format = region.includes('ES3OBJKEY') ? 'json' : 'es3';
    let entries = [];
    if (format === 'es3') {
      let m, leftover = region; ENTRY_RE.lastIndex = 0;
      while ((m = ENTRY_RE.exec(region))) entries.push({ low: +m[1], high: +m[2], guid: m[3], mat: +m[4] });
      leftover = region.replace(ENTRY_RE, '');
      if (/[^{},\s]/.test(leftover)) throw new Error('Unrecognised outfit structure — refusing to edit so nothing is damaged.');
    } else {
      const obj = JSON.parse(region);
      for (const [key, v] of Object.entries(obj)) {
        const km = key.match(/ES3OBJKEY:(\{.*\})$/);
        if (!km || !v || !v.guid || typeof v.materialOption !== 'number' || Object.keys(v).length !== 2) throw new Error('Unrecognised outfit structure — refusing to edit.');
        const kk = JSON.parse(km[1]);
        entries.push({ low: kk.low, high: kk.high, guid: v.guid.value, mat: v.materialOption });
      }
    }
    entries.forEach(e => { e.bit = keyToBit(e.low, e.high); });
    return {
      format, start, end, entries,
      newline: region.includes('\r\n') || text.includes('\r\n') ? '\r\n' : '\n',
      indent: lineIndent(text, it),
      owned: parseOwned(text),
      encodingNote: text.charCodeAt(0) === 0xfeff ? 'bom' : '',
    };
  }
  function parseOwned(text) {
    const w = text.indexOf('"PlayerWardrobe"');
    if (w < 0) return null;
    const o = text.indexOf('"OwnedItems"', w);
    if (o < 0) return null;
    const s = text.indexOf('[', o), e = matchBrace(text, s);
    return new Set(text.slice(s, e).match(/[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}/g) || []);
  }

  // ---------- serialise ----------
  function serialiseItems(info, entries) {
    const NL = info.newline, b = info.indent;
    if (info.format === 'es3') {
      const i1 = b + '\t', i2 = b + '\t\t', i3 = b + '\t\t\t';
      if (!entries.length) return '{' + NL + b + '}';
      return '{' + entries.map(e =>
        `{${NL}${i2}"low" : ${e.low},${NL}${i2}"high" : ${e.high}${NL}${i1}}:{${NL}` +
        `${i2}"guid" : {${NL}${i3}"value" : "${e.guid}"${NL}${i2}},${NL}${i2}"materialOption" : ${e.mat}${NL}${i1}}`
      ).join(',') + NL + b + '}';
    }
    const obj = {};
    for (const e of entries) obj['\u0000ES3OBJKEY:' + JSON.stringify({ low: e.low, high: e.high })] = { guid: { value: e.guid }, materialOption: e.mat };
    const unit = (b.match(/^ +/) ? '  ' : '\t');
    return JSON.stringify(obj, null, unit).split('\n').join(NL + b);
  }
  // slots: Map(bit -> {guid, mat}) describing the desired outfit. Returns new text.
  function applyOutfit(text, info, slots) {
    const out = [], seen = new Set();
    for (const e of info.entries) {
      if (e.bit === null) { out.push(e); continue; } // unknown key: keep untouched
      seen.add(e.bit);
      const want = slots.get(e.bit);
      if (!want) continue; // slot cleared
      out.push({ ...e, guid: want.guid, mat: want.mat });
    }
    for (const [bit, want] of [...slots.entries()].sort((a, b) => a[0] - b[0])) {
      if (seen.has(bit)) continue;
      const k = bitToKey(bit);
      out.push({ low: k.low, high: k.high, guid: want.guid, mat: want.mat, bit });
    }
    for (const e of out) {
      if (!/^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/.test(e.guid)) throw new Error('Invalid GUID ' + e.guid);
      if (!Number.isInteger(e.mat) || e.mat < 0 || e.mat > 255) throw new Error('Invalid material option');
    }
    return text.slice(0, info.start) + serialiseItems(info, out) + text.slice(info.end + 1);
  }
  function slotsFromInfo(info) {
    const m = new Map();
    for (const e of info.entries) if (e.bit !== null) m.set(e.bit, { guid: e.guid, mat: e.mat });
    return m;
  }

  // ---------- high-level ----------
  async function load(bytes) {
    const encrypted = !isPlaintext(bytes);
    const plain = encrypted ? await decrypt(bytes) : bytes;
    const text = bytesToText(plain);
    return { encrypted, text, info: parseSave(text), originalBytes: bytes };
  }
  // Produce output bytes and verify them before anything is written.
  async function build(save, slots, { encrypt: doEncrypt = true } = {}) {
    const newText = applyOutfit(save.text, save.info, slots);
    const info2 = parseSave(newText);
    // Everything outside the Items block must be identical.
    if (newText.slice(0, info2.start) !== save.text.slice(0, save.info.start) ||
        newText.slice(info2.end + 1) !== save.text.slice(save.info.end + 1)) throw new Error('Integrity check failed (data outside the outfit changed). Nothing was written.');
    const got = slotsFromInfo(info2);
    for (const [bit, w] of slots) { const g = got.get(bit); if (!g || g.guid !== w.guid || g.mat !== w.mat) throw new Error('Integrity check failed (slot ' + bit + '). Nothing was written.'); }
    if (got.size !== slots.size) throw new Error('Integrity check failed (slot count). Nothing was written.');
    const plain = textToBytes(newText);
    if (!doEncrypt) return { bytes: plain, text: newText };
    const enc = await encrypt(plain);
    if (!bytesEqual(await decrypt(enc), plain)) throw new Error('Encryption round-trip check failed. Nothing was written.');
    return { bytes: enc, text: newText };
  }

  const api = { PASSWORD, decrypt, encrypt, isPlaintext, bytesToText, textToBytes, bytesEqual,
    parseSave, applyOutfit, serialiseItems, slotsFromInfo, bitToKey, keyToBit, load, build };
  if (typeof module !== 'undefined' && module.exports) module.exports = api; else root.ES3 = api;
})(typeof window !== 'undefined' ? window : globalThis);
