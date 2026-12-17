/* app.js — UI for the Phasmophobia Character Customiser. All processing is local. */
(() => {
  'use strict';
  const CAT = window.PHASMO_CATALOGUE, ES3 = window.ES3;
  const $ = s => document.querySelector(s);
  const esc = s => String(s).replace(/[&<>"']/g, c => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' }[c]));
  const store = {
    get(k, d) { try { const v = localStorage.getItem('pcc.' + k); return v ? JSON.parse(v) : d; } catch { return d; } },
    set(k, v) { try { localStorage.setItem('pcc.' + k, JSON.stringify(v)); } catch { } },
  };

  // ---------- catalogue indexes ----------
  const byGuid = new Map(CAT.items.map(i => [i.guid, i]));
  const SLOT = CAT.slots;
  const slotBits = Object.keys(SLOT).map(Number);
  const groups = [...new Set(slotBits.sort((a, b) => a - b).map(b => SLOT[b].group))];
  const GROUP_ORDER = ['Character', 'Hair & face', 'Headwear & eyewear', 'Clothing', 'Piercings', 'Rings', 'Jewellery', 'Extras'];
  groups.sort((a, b) => GROUP_ORDER.indexOf(a) - GROUP_ORDER.indexOf(b));
  const ORDER = CAT.slotOrder || slotBits;
  const slotsOfGroup = g => ORDER.filter(b => SLOT[b] && SLOT[b].group === g);
  const itemsForSlot = bit => CAT.items.filter(i => i.slots.includes(bit));
  const characters = itemsForSlot(0);

  // ---------- state ----------
  const S = {
    save: null, fileName: 'SaveFile.txt', dir: null, fileHandle: null,
    original: new Map(), slots: new Map(), equippedAtLoad: new Set(),
    group: 'Character', slot: 0, matchBody: store.get('matchBody', true),
    nick: store.get('nicknames', {}),
  };

  const toast = (msg, err) => {
    const d = document.createElement('div'); if (err) d.className = 'err'; d.textContent = msg;
    $('#toast').appendChild(d); setTimeout(() => d.remove(), err ? 9000 : 4500);
  };
  const fail = e => { console.error(e); toast(e.message || String(e), true); };

  // ---------- naming ----------
  function charName(it) { return S.nick[it.guid] || it.nickname || it.name; }
  function itemName(it) { return it.slots.includes(0) ? charName(it) : it.name; }
  function describe(v) {
    if (!v) return 'None';
    const it = byGuid.get(v.guid);
    if (!it) return 'Unrecognised item …' + v.guid.slice(-6);
    const o = it.options[v.mat];
    return itemName(it) + (o && it.options.length > 1 ? ` (${o.label})` : (!o && v.mat ? ` (option ${v.mat})` : ''));
  }

  // ---------- ownership ----------
  function allowed(it) {
    if (it.slots.some(s => CAT.baseSlots.includes(s))) return true;
    if (S.equippedAtLoad.has(it.guid)) return true;
    return !!(S.save && S.save.info.owned && S.save.info.owned.has(it.guid));
  }

  // ---------- load ----------
  async function loadBytes(bytes, name) {
    const save = await ES3.load(bytes);
    S.save = save; S.fileName = name || 'SaveFile.txt';
    S.original = ES3.slotsFromInfo(save.info); S.slots = new Map(S.original);
    S.equippedAtLoad = new Set([...S.original.values()].map(v => v.guid));
    $('#import').style.display = 'none'; $('#editor').classList.add('on'); $('#bar').classList.add('on');
    startViewer();
    ['#st1', '#st2'].forEach(s => $(s).classList.add('on'));
    const owned = save.info.owned;
    const unknown = save.info.entries.filter(e => e.bit === null || !byGuid.has(e.guid)).length;
    $('#savestatus').innerHTML =
      `${save.encrypted ? 'Encrypted' : 'Unencrypted'} save · ${save.info.format === 'es3' ? 'game format' : 'editor JSON format'}<br>` +
      `${save.info.entries.length} outfit slots · ${owned ? owned.size + ' owned cosmetics' : 'ownership list not found'}` +
      (unknown ? `<br><span style="color:var(--warn)">${unknown} item(s) not in the catalogue — kept as-is</span>` : '');
    if (!owned) toast('No ownership list found in this save, so only base items and items already worn can be selected.');
    $('#apply').hidden = !S.dir;
    $('#download').classList.toggle('primary', !S.dir);
    render();
  }

  // ---------- File System Access (optional) ----------
  const fsSupported = 'showDirectoryPicker' in window;
  const idb = (() => {
    const open = () => new Promise((res, rej) => { const r = indexedDB.open('pcc', 1); r.onupgradeneeded = () => r.result.createObjectStore('h'); r.onsuccess = () => res(r.result); r.onerror = () => rej(r.error); });
    return {
      async get(k) { try { const db = await open(); return await new Promise(r => { const q = db.transaction('h').objectStore('h').get(k); q.onsuccess = () => r(q.result); q.onerror = () => r(null); }); } catch { return null; } },
      async set(k, v) { try { const db = await open(); db.transaction('h', 'readwrite').objectStore('h').put(v, k); } catch { } },
    };
  })();
  async function useDir(dir) {
    let fh;
    try { fh = await dir.getFileHandle('SaveFile.txt'); }
    catch { throw new Error('SaveFile.txt was not found in that folder. Pick the "Phasmophobia" folder inside LocalLow\\Kinetic Games.'); }
    S.dir = dir; S.fileHandle = fh; idb.set('dir', dir);
    const f = await fh.getFile();
    await loadBytes(new Uint8Array(await f.arrayBuffer()), 'SaveFile.txt');
  }
  async function pickFolder() {
    const dir = await window.showDirectoryPicker({ id: 'phasmo-save', mode: 'readwrite' });
    await useDir(dir);
  }
  async function reopen() {
    const dir = await idb.get('dir'); if (!dir) return;
    if ((await dir.requestPermission({ mode: 'readwrite' })) !== 'granted') throw new Error('Permission to the save folder was not granted.');
    await useDir(dir);
  }

  // ---------- editing ----------
  function setSlot(bit, guid, mat) {
    if (guid == null) S.slots.delete(bit); else S.slots.set(bit, { guid, mat: mat || 0 });
  }
  function selectCharacter(it) {
    const cur = S.slots.get(0);
    setSlot(0, it.guid, cur && cur.guid === it.guid ? cur.mat : 0);
    if (S.matchBody) {
      const m = it.name.match(/^(Female|Male) (\d+)/);
      if (m) for (const [bit, part] of [[34, 'Arms'], [33, 'Legs']]) {
        const body = CAT.items.find(x => x.slots.includes(bit) && x.name === `${m[1]} ${part} ${m[2]}`);
        if (body) setSlot(bit, body.guid, S.slots.get(0).mat < body.options.length ? S.slots.get(0).mat : 0);
      }
    }
  }
  // When swapping an item in a slot, keep the chosen variant where the new item has an equivalent
  // (same label, e.g. Blonde -> Blonde); otherwise the same index if it exists; otherwise 0.
  function carryOption(cur, it) {
    if (!cur) return 0;
    if (cur.guid === it.guid) return cur.mat;
    const old = byGuid.get(cur.guid), lab = old && old.options[cur.mat] && old.options[cur.mat].label;
    if (lab) { const i = it.options.findIndex(o => o.label.toLowerCase() === lab.toLowerCase()); if (i >= 0) return i; }
    return cur.mat < it.options.length ? cur.mat : 0;
  }
  function ownHair(it) {
    const m = it.name.match(/^(Female|Male) (\d+)/); if (!m) return null;
    return CAT.items.find(x => x.slots.includes(2) && x.name === `Hair style ${m[1][0]}${m[2]}`);
  }

  // ---------- rendering ----------
  function swatch(rgba) {
    if (!rgba) return '#555';
    const [r, g, b] = rgba.map(v => Math.round(Math.min(1, Math.max(0, v)) * 255));
    return `rgb(${r},${g},${b})`;
  }
  function changedGroups() {
    const s = new Set();
    for (const b of new Set([...S.original.keys(), ...S.slots.keys()])) {
      const a = S.original.get(b), c = S.slots.get(b);
      if (JSON.stringify(a) !== JSON.stringify(c) && SLOT[b]) s.add(SLOT[b].group);
    }
    return s;
  }
  function render() {
    const cg = changedGroups();
    $('#tabs').innerHTML = groups.map(g => `<button data-g="${esc(g)}" class="${g === S.group ? 'on' : ''}">${esc(g)}${cg.has(g) ? '<span class="dot"></span>' : ''}</button>`).join('');
    if (!slotsOfGroup(S.group).includes(S.slot)) S.slot = slotsOfGroup(S.group)[0];
    $('#panel').innerHTML = S.group === 'Character' ? renderCharacter() : renderSlotGroup();
    renderChanges(); renderPreview(); renderPresets();
    document.querySelectorAll('[data-thumb]').forEach(async el => { const u = V && await V.thumb(el.dataset.thumb); if (u) el.style.backgroundImage = `url('${u}')`; });
    const n = countChanges();
    $('#barinfo').textContent = n ? `${n} slot${n > 1 ? 's' : ''} changed` : 'No changes yet';
    $('#st3').classList.toggle('on', n > 0);
  }
  const ICONS = window.PCC_ICONS || {};
  function itemCard(it, bit, on) {
    const ok = allowed(it);
    const icon = ICONS[it.guid];
    const owned = S.save && S.save.info.owned && S.save.info.owned.has(it.guid);
    const base = it.slots.some(s => CAT.baseSlots.includes(s));
    const tags = [on ? '<span class="tag-eq">Equipped</span>' : '',
      !ok ? '<span class="tag-lock">🔒 Not owned</span>' : (owned ? '<span class="tag-own">Owned</span>' : (base ? '<span class="tag-own">Base</span>' : (S.equippedAtLoad.has(it.guid) ? '<span class="tag-own">Worn</span>' : '')))].join('');
    const sw = it.options.length > 1 && it.options.some(o => o.rgba && o.rgba.slice(0, 3).some(x => x > 0.001)) ? `<div class="sw">${it.options.slice(0, 14).map(o => `<i style="background:${swatch(o.rgba)}"></i>`).join('')}</div>` : '';
    return `<button class="item ${bit === 0 ? 'char' : ''} ${on ? 'on' : ''} ${ok ? '' : 'locked'}" data-guid="${it.guid}" data-bit="${bit}" ${ok ? '' : 'title="Not owned — unlock it in-game first"'}>
      ${icon ? `<span class="ico" style="background-image:url('${icon}')"></span>` : (V && V.ready && V.manifest && V.manifest.items[it.guid] && V.manifest.items[it.guid].static ? `<span class="ico" data-thumb="${it.guid}" title="Rendered from the game model (no icon in the game files)"></span>` : '')}
      <span class="nm">${esc(itemName(it))}</span><span class="tags">${tags}</span>${sw}</button>`;
  }
  function optionRow(bit) {
    const v = S.slots.get(bit); if (!v) return '';
    const it = byGuid.get(v.guid); if (!it || it.options.length < 2) return '';
    return `<div class="sec">Variant</div><div class="opts">${it.options.map((o, i) =>
      `<button class="opt ${i === v.mat ? 'on' : ''}" data-opt="${i}" data-bit="${bit}"><i style="background:${swatch(o.rgba)}"></i>${esc(o.label)}</button>`).join('')}</div>`;
  }
  function renderCharacter() {
    const cur = S.slots.get(0);
    const chars = characters.map(c => itemCard(c, 0, cur && cur.guid === c.guid)).join('');
    const curIt = cur && byGuid.get(cur.guid);
    const hair = curIt && ownHair(curIt);
    return `<div class="row" style="justify-content:space-between">
        <label class="chk"><input type="checkbox" id="matchbody" ${S.matchBody ? 'checked' : ''}> Switch arms &amp; legs to match the character</label>
        ${curIt ? `<span class="row"><button class="btn small" id="rename">Rename “${esc(charName(curIt))}”</button>
        ${hair ? `<button class="btn small" id="ownhair">Use ${esc(charName(curIt))}'s own hairstyle</button>` : ''}</span>` : ''}
      </div>
      <div class="sec">Base character</div><div class="grid">${chars}</div>
      ${optionRow(0)}
      <div class="sec">Body parts</div>
      ${[34, 33].map(b => `<div class="status" style="margin-bottom:6px">${esc(SLOT[b].label)}: ${esc(describe(S.slots.get(b)))}</div>`).join('')}
      <p class="status">Hair is chosen separately under <b>Hair &amp; face</b>, so any hairstyle can go on any character.</p>`;
  }
  function renderSlotGroup() {
    const bits = slotsOfGroup(S.group), bit = S.slot;
    const chips = bits.length > 1 ? `<div class="chips">${bits.map(b => {
      const v = S.slots.get(b); const it = v && byGuid.get(v.guid);
      return `<button class="chip ${b === bit ? 'on' : ''}" data-slot="${b}">${esc(SLOT[b].label)}<span class="eq">${v ? '· ' + esc(it ? itemName(it).replace(/^(Ring|Earring|Eyebrow|Nose) /, '') : '?') : ''}</span></button>`;
    }).join('')}</div>` : '';
    const v = S.slots.get(bit);
    const list = itemsForSlot(bit).sort((a, b) => (allowed(b) - allowed(a)) || a.name.localeCompare(b.name));
    const required = CAT.requiredSlots.includes(bit);
    const none = required ? '' : `<button class="item ${!v ? 'on' : ''}" data-guid="" data-bit="${bit}"><span class="nm">None</span><span class="sub">Leave this slot empty</span></button>`;
    const unknown = v && !byGuid.has(v.guid) ? `<button class="item on" data-bit="${bit}" data-keep="1"><span class="nm">Unrecognised item</span><span class="sub mono">${esc(v.guid)}</span></button>` : '';
    const multi = list.some(i => i.slots.length > 1) ? `<div class="row" style="margin-bottom:10px"><button class="btn small" id="copyall">Copy “${esc(describe(v))}” to every ${esc(S.group === 'Rings' ? 'finger' : 'slot in this group')}</button></div>` : '';
    return `${chips}${v && multi ? multi : ''}<div class="sec" style="margin-top:0">${esc(SLOT[bit].label)}</div>
      <div class="grid">${none}${unknown}${list.map(it => itemCard(it, bit, v && v.guid === it.guid)).join('')}</div>${optionRow(bit)}`;
  }
  function countChanges() {
    let n = 0; for (const b of new Set([...S.original.keys(), ...S.slots.keys()])) if (JSON.stringify(S.original.get(b)) !== JSON.stringify(S.slots.get(b))) n++; return n;
  }
  function changeList() {
    const out = [];
    for (const b of [...new Set([...S.original.keys(), ...S.slots.keys()])].sort((a, b) => a - b)) {
      const a = S.original.get(b), c = S.slots.get(b);
      if (JSON.stringify(a) !== JSON.stringify(c)) out.push(`<div>${esc(SLOT[b] ? SLOT[b].label : 'Slot ' + b)}: ${esc(describe(a))} → <b>${esc(describe(c))}</b></div>`);
    }
    return out.join('');
  }
  function renderChanges() { $('#changes').innerHTML = changeList() || '<span class="status">Nothing changed.</span>'; }

  // ---------- 3D preview (authentic game assets from pack/) ----------
  const V = window.PCCViewer;
  let viewerStarted = false, previewTimer = null;
  function startViewer() {
    if (viewerStarted) return; viewerStarted = true;
    const stage = $('#stage');
    if (!V || !window.PCC_MANIFEST || !window.THREE) {
      stage.innerHTML = `<div class="pv-missing"><b>3D preview assets not found.</b><br>
        The preview uses models, textures and icons extracted from your own Phasmophobia install.
        Run <code>tools\\extract_assets.bat</code> once (it reads your game files, changes nothing) and reload this page.
        Save editing works without it.</div>`;
      $('.pv-tools').style.display = 'none';
      return;
    }
    try { V.init(stage); V.onStatus = (t, err) => { $('#pvstatus').textContent = t || ''; $('#pvstatus').style.color = err ? 'var(--bad)' : ''; }; }
    catch (e) { stage.innerHTML = `<div class="pv-missing"><b>3D preview could not start:</b> ${esc(e.message)}</div>`; }
  }
  function renderPreview() {
    const ch = S.slots.get(0), chIt = ch && byGuid.get(ch.guid);
    $('#who').textContent = chIt ? charName(chIt) : '';
    if (!V || !V.ready) return;
    clearTimeout(previewTimer);
    previewTimer = setTimeout(() => V.show(new Map(S.slots)), 30);
  }

  // ---------- presets ----------
  const presets = () => store.get('presets', []);
  function renderPresets() {
    const p = presets();
    $('#presetlist').innerHTML = p.length ? p.map((x, i) => `<div class="p"><span title="${esc(x.name)}">${esc(x.name)}</span><span class="row" style="gap:4px;flex-wrap:nowrap">
      <button class="btn small" data-pload="${i}">Load</button><button class="btn small" data-pdel="${i}" aria-label="Delete">✕</button></span></div>`).join('')
      : '<span class="status">Save outfits here to restore them later — handy if the in-game store resets your look.</span>';
  }
  function loadPreset(i) {
    const p = presets()[i]; if (!p) return;
    let skipped = 0;
    for (const [bit, v] of Object.entries(p.slots)) {
      const it = byGuid.get(v.guid), b = +bit;
      if (!SLOT[b] || !it || !it.slots.includes(b) || !allowed(it)) { skipped++; continue; }
      setSlot(b, v.guid, v.mat);
    }
    for (const b of p.cleared || []) if (!CAT.requiredSlots.includes(b)) S.slots.delete(b);
    toast(`Loaded “${p.name}”` + (skipped ? ` — ${skipped} item(s) skipped (not owned or unknown)` : ''));
    render();
  }

  // ---------- apply ----------
  const stamp = () => new Date().toISOString().replace(/[:T]/g, '-').slice(0, 19);
  function download(bytes, name) {
    const url = URL.createObjectURL(new Blob([bytes], { type: 'application/octet-stream' }));
    const a = document.createElement('a'); a.href = url; a.download = name; document.body.appendChild(a); a.click(); a.remove();
    setTimeout(() => URL.revokeObjectURL(url), 4000);
  }
  async function buildOut() { return ES3.build(S.save, S.slots, { encrypt: true }); }
  async function writeFile(dir, name, bytes) {
    const fh = await dir.getFileHandle(name, { create: true }); const w = await fh.createWritable(); await w.write(bytes); await w.close(); return fh;
  }
  async function applyToFolder() {
    const out = await buildOut();
    // Refuse if the file changed on disk since it was loaded (e.g. the game was running).
    const cur = new Uint8Array(await (await S.fileHandle.getFile()).arrayBuffer());
    if (!ES3.bytesEqual(cur, S.save.originalBytes)) throw new Error('SaveFile.txt changed since it was loaded (is Phasmophobia running?). Close the game and import again — nothing was written.');
    const bk = `SaveFile.backup-${stamp()}.txt`;
    await writeFile(S.dir, bk, S.save.originalBytes);
    const check = await (await (await S.dir.getFileHandle(bk)).getFile()).arrayBuffer();
    if (!ES3.bytesEqual(new Uint8Array(check), S.save.originalBytes)) throw new Error('Backup verification failed — nothing was written.');
    await writeFile(S.dir, 'SaveFile.txt', out.bytes);
    if ($('#plaincopy').checked) await writeFile(S.dir, `SaveFile.modified-unencrypted-${stamp()}.txt`, ES3.textToBytes(out.text));
    const back = new Uint8Array(await (await S.fileHandle.getFile()).arrayBuffer());
    if (!ES3.bytesEqual(back, out.bytes)) throw new Error('Read-back check failed. Restore from ' + bk);
    await loadBytes(back, 'SaveFile.txt');
    $('#st4').classList.add('on');
    toast(`Outfit applied. Original backed up as ${bk}. You can launch Phasmophobia now.`);
  }
  async function downloadOut() {
    const out = await buildOut();
    download(S.save.originalBytes, `SaveFile.backup-${stamp()}.txt`);
    setTimeout(() => {
      download(out.bytes, 'SaveFile.txt');
      if ($('#plaincopy').checked) download(ES3.textToBytes(out.text), 'SaveFile.modified-unencrypted.txt');
    }, 400);
    toast('Downloaded a backup and the modified SaveFile.txt. Replace the file in your save folder with it, then launch the game.');
  }

  // ---------- events ----------
  $('#copypath').onclick = () => navigator.clipboard && navigator.clipboard.writeText($('#savepath').textContent).then(() => toast('Path copied — paste it into the folder picker\'s address bar.'));
  $('#pickfolder').onclick = () => pickFolder().catch(e => e.name !== 'AbortError' && fail(e));
  $('#reopen').onclick = () => reopen().catch(fail);
  $('#pickfile').onclick = () => $('#fileinput').click();
  $('#fileinput').onchange = async e => { const f = e.target.files[0]; if (!f) return; S.dir = null; try { await loadBytes(new Uint8Array(await f.arrayBuffer()), f.name); } catch (er) { fail(er); } e.target.value = ''; };
  if (!fsSupported) { $('#pickfolder').disabled = true; $('#fsnote').textContent = 'Direct folder access needs Chrome or Edge. In this browser, choose the file and download the result instead.'; }
  else idb.get('dir').then(d => { if (d) $('#reopen').hidden = false; });

  $('#tabs').onclick = e => { const b = e.target.closest('button[data-g]'); if (b) { S.group = b.dataset.g; S.slot = slotsOfGroup(S.group)[0]; render(); } };
  $('#panel').onclick = e => {
    const chip = e.target.closest('[data-slot]'); if (chip) { S.slot = +chip.dataset.slot; return render(); }
    const opt = e.target.closest('[data-opt]'); if (opt) { const b = +opt.dataset.bit, v = S.slots.get(b); setSlot(b, v.guid, +opt.dataset.opt); if (b === 0 && S.matchBody) selectCharacter(byGuid.get(v.guid)); return render(); }
    if (e.target.id === 'ownhair') { const c = byGuid.get(S.slots.get(0).guid), h = ownHair(c); const cur = S.slots.get(2); setSlot(2, h.guid, carryOption(cur, h)); return render(); }
    if (e.target.id === 'rename') { const c = byGuid.get(S.slots.get(0).guid); const n = prompt('Name for ' + c.name + ' (stored only in this browser):', charName(c)); if (n !== null) { if (n.trim()) S.nick[c.guid] = n.trim().slice(0, 30); else delete S.nick[c.guid]; store.set('nicknames', S.nick); render(); } return; }
    if (e.target.id === 'copyall') { const v = S.slots.get(S.slot), it = byGuid.get(v.guid); for (const b of slotsOfGroup(S.group)) if (it.slots.includes(b)) setSlot(b, v.guid, v.mat); return render(); }
    const card = e.target.closest('.item'); if (!card || card.dataset.keep) return;
    const bit = +card.dataset.bit, guid = card.dataset.guid;
    if (!guid) { setSlot(bit, null); return render(); }
    const it = byGuid.get(guid);
    if (!allowed(it)) return toast('You don\'t own this item. Unlock it in-game first — this tool never changes ownership.', true);
    if (bit === 0) selectCharacter(it);
    else setSlot(bit, guid, carryOption(S.slots.get(bit), it));
    render();
  };
  $('#panel').onchange = e => { if (e.target.id === 'matchbody') { S.matchBody = e.target.checked; store.set('matchBody', S.matchBody); } };
  $('#v-full').onclick = () => { V && V.view('full'); $('#v-full').classList.add('on'); $('#v-face').classList.remove('on'); };
  $('#v-face').onclick = () => { V && V.view('portrait'); $('#v-face').classList.add('on'); $('#v-full').classList.remove('on'); };
  $('#revert').onclick = () => { S.slots = new Map(S.original); render(); };

  $('#savepreset').onclick = () => {
    const name = prompt('Preset name:', 'Outfit ' + (presets().length + 1)); if (!name) return;
    const slots = {}; for (const [b, v] of S.slots) if (byGuid.has(v.guid)) slots[b] = v;
    const cleared = slotBits.filter(b => !S.slots.has(b));
    store.set('presets', [...presets(), { name: name.slice(0, 40), created: Date.now(), slots, cleared }]); renderPresets();
  };
  $('#presetlist').onclick = e => {
    const l = e.target.closest('[data-pload]'); if (l) return loadPreset(+l.dataset.pload);
    const d = e.target.closest('[data-pdel]'); if (d && confirm('Delete this preset?')) { const p = presets(); p.splice(+d.dataset.pdel, 1); store.set('presets', p); renderPresets(); }
  };
  $('#exportpresets').onclick = () => download(new TextEncoder().encode(JSON.stringify({ type: 'phasmo-outfit-presets', version: 1, presets: presets() }, null, 2)), 'phasmo-outfit-presets.json');
  $('#importpresets').onclick = () => $('#presetfile').click();
  $('#presetfile').onchange = async e => {
    try {
      const j = JSON.parse(await e.target.files[0].text());
      if (j.type !== 'phasmo-outfit-presets' || !Array.isArray(j.presets)) throw new Error('Not a presets file.');
      const clean = j.presets.filter(p => p && typeof p.name === 'string' && p.slots && typeof p.slots === 'object').map(p => ({
        name: p.name.slice(0, 40), created: +p.created || Date.now(), cleared: (p.cleared || []).filter(Number.isInteger),
        slots: Object.fromEntries(Object.entries(p.slots).filter(([b, v]) => SLOT[b] && v && byGuid.has(v.guid) && Number.isInteger(v.mat)).map(([b, v]) => [b, { guid: v.guid, mat: v.mat }])) }));
      store.set('presets', [...presets(), ...clean]); renderPresets(); toast(`Imported ${clean.length} preset(s).`);
    } catch (er) { fail(er); } e.target.value = '';
  };

  $('#dlbackup').onclick = () => S.save && download(S.save.originalBytes, `SaveFile.backup-${stamp()}.txt`);
  $('#download').onclick = () => downloadOut().catch(fail);
  $('#apply').onclick = () => {
    if (!countChanges()) return toast('Nothing to apply yet.');
    $('#confirmbody').innerHTML = changeList(); $('#bkname').textContent = `SaveFile.backup-${stamp()}.txt`; $('#confirm').showModal();
  };
  $('#cno').onclick = () => $('#confirm').close();
  $('#cyes').onclick = async () => { $('#confirm').close(); try { await applyToFolder(); } catch (e) { fail(e); } };
  $('#launch').onclick = () => $('#st4').classList.add('on');
})();
