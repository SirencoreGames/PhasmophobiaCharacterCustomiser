/* viewer.js — real-time 3D preview built from the locally extracted game assets (pack/).
 * Loading uses <script> chunks so it works from file:// with no server and no network.
 * Pieces are skinned onto the PCPlayer skeleton by bone name using each mesh's own bind
 * poses — the same way the game assembles a character, so cross-character combinations
 * (e.g. Grace's hair on Meg) are positioned from asset data, not hand-tuned offsets. */
(function () {
  'use strict';
  const T = window.THREE;
  const PACK = 'pack/';
  // ---------- chunk loader ----------
  const defs = new Map(), waiting = new Map();
  window.PCC = { def(id, data) { defs.set(id, data); const w = waiting.get(id); if (w) { waiting.delete(id); w.forEach(f => f.res(data)); } } };
  function chunk(dir, id) {
    if (defs.has(id)) return Promise.resolve(defs.get(id));
    return new Promise((res, rej) => {
      const list = waiting.get(id);
      if (list) { list.push({ res, rej }); return; }
      waiting.set(id, [{ res, rej }]);
      const s = document.createElement('script'); s.src = PACK + dir + '/' + id + '.js'; s.async = true;
      s.onerror = () => { const w = waiting.get(id) || []; waiting.delete(id); w.forEach(f => f.rej(new Error('missing ' + id))); };
      document.head.appendChild(s);
    });
  }
  async function gunzip(b64, Type) {
    const bin = Uint8Array.from(atob(b64), c => c.charCodeAt(0));
    const ds = new Blob([bin]).stream().pipeThrough(new DecompressionStream('gzip'));
    const buf = await new Response(ds).arrayBuffer();
    return new Type(buf);
  }

  // ---------- state ----------
  let M = null, renderer, scene, camera, controls, rig, bones = {}, skeletonRoot, sockets = {};
  const geoCache = new Map(), texCache = new Map(), matCache = new Map();
  let current = new Map(); // part key -> Object3D
  let buildToken = 0;
  const api = { ready: false, available: false, onStatus: null };

  function status(s, err) { if (api.onStatus) api.onStatus(s, err); }

  function init(container) {
    M = window.PCC_MANIFEST || null;
    api.available = !!(M && T);
    if (!api.available) return api;
    renderer = new T.WebGLRenderer({ antialias: true, alpha: true, preserveDrawingBuffer: true });
    renderer.setPixelRatio(Math.min(2, window.devicePixelRatio || 1));
    renderer.outputColorSpace = T.SRGBColorSpace;
    renderer.toneMapping = T.ACESFilmicToneMapping; renderer.toneMappingExposure = 1.0;
    container.appendChild(renderer.domElement);
    scene = new T.Scene();
    const pmrem = new T.PMREMGenerator(renderer);
    scene.environment = pmrem.fromScene(new T.RoomEnvironment(), 0.04).texture;
    scene.add(new T.HemisphereLight(0xffffff, 0x404040, 0.6));
    const key = new T.DirectionalLight(0xffffff, 1.4); key.position.set(1.2, 2.2, 2.5); scene.add(key);
    const rim = new T.DirectionalLight(0xffffff, 0.5); rim.position.set(-2, 1.5, -2); scene.add(rim);
    camera = new T.PerspectiveCamera(28, 1, 0.05, 50);
    controls = new T.OrbitControls(camera, renderer.domElement);
    controls.enableDamping = true; controls.enablePan = false; controls.minDistance = 0.35; controls.maxDistance = 6;
    buildSkeleton();
    const ro = new ResizeObserver(() => resize(container)); ro.observe(container); resize(container);
    view('full');
    renderer.setAnimationLoop(() => { controls.update(); renderer.render(scene, camera); });
    api.ready = true;
    return api;
  }
  function resize(el) {
    const w = el.clientWidth, h = el.clientHeight || w * 1.4;
    renderer.setSize(w, h, false); camera.aspect = w / h; camera.updateProjectionMatrix();
  }

  function trs(o, r) { o.position.fromArray(r.p); o.quaternion.fromArray(r.q); o.scale.fromArray(r.s); }
  function buildSkeleton() {
    const S = M.skeleton;
    rig = new T.Group(); scene.add(rig);
    let parent = rig;
    // chain from the rest rig's prefab root down to CC_Base_BoneRoot (root itself is the origin)
    for (const c of S.rootChain.slice(1)) { const g = new T.Group(); trs(g, c); parent.add(g); parent = g; }
    const list = S.bones.map(b => { const bo = new T.Bone(); bo.name = b.name; trs(bo, b); bo.userData.pc = b; bones[b.name] = bo; return bo; });
    S.bones.forEach((b, i) => { (b.parent == null ? parent : list[b.parent]).add(list[i]); });
    skeletonRoot = list[0];
    applyPose();
    for (const [n, s] of Object.entries(S.sockets)) {
      const g = new T.Group(); g.name = n; trs(g, s); (bones[s.parentName] || parent).add(g); sockets[n] = g;
    }
    settle();
  }
  // stand on the floor (lowest bone) and centre on the hip
  function settle() {
    rig.position.set(0, 0, 0); rig.updateMatrixWorld(true);
    let minY = Infinity; const v = new T.Vector3();
    for (const b of Object.values(bones)) { v.setFromMatrixPosition(b.matrixWorld); if (isFinite(v.y)) minY = Math.min(minY, v.y); }
    const hip = new T.Vector3().setFromMatrixPosition((bones['CC_Base_Hip'] || skeletonRoot).matrixWorld);
    if (isFinite(minY)) rig.position.set(-hip.x, -minY + 0.005, -hip.z);
    rig.updateMatrixWorld(true);
  }
  // Each investigator has their own skeleton (proportions differ per character); cosmetics are bound to it by bone name.
  let skelName = '';
  function setSkeleton(name) {
    const sk = M.skeletons && M.skeletons[name];
    if (!sk || name === skelName) return;
    skelName = name;
    for (const [n, r] of Object.entries(sk.rest)) if (bones[n]) trs(bones[n], r);
    applyPose(); settle();
  }
  // Neutral standing pose: the PCPlayer rest pose is used as-is unless its arms are horizontal
  // (a T-pose), in which case the upper arms are lowered. Measured from the skeleton itself.
  function applyPose() {
    rig.updateMatrixWorld(true);
    for (const side of ['L', 'R']) {
      const up = bones[`CC_Base_${side}_Upperarm`], fo = bones[`CC_Base_${side}_Forearm`];
      if (!up || !fo) continue;
      const a = new T.Vector3().setFromMatrixPosition(up.matrixWorld), b = new T.Vector3().setFromMatrixPosition(fo.matrixWorld);
      const dir = b.sub(a).normalize();
      const angleFromDown = Math.acos(Math.max(-1, Math.min(1, -dir.y)));
      const target = T.MathUtils.degToRad(12);
      if (angleFromDown > T.MathUtils.degToRad(35)) {
        const axisW = new T.Vector3().crossVectors(dir, new T.Vector3(0, -1, 0)).normalize();
        const qW = new T.Quaternion().setFromAxisAngle(axisW, angleFromDown - target);
        const parentQ = new T.Quaternion(); up.parent.getWorldQuaternion(parentQ);
        const curW = new T.Quaternion(); up.getWorldQuaternion(curW);
        up.quaternion.copy(parentQ.invert().multiply(qW.multiply(curW)));
        up.updateMatrixWorld(true);
      }
    }
    api.poseNote = 'rest pose from PCPlayer; arms lowered only if the rest pose is a T-pose';
  }

  // ---------- assets ----------
  async function geometry(id) {
    if (geoCache.has(id)) return geoCache.get(id);
    const p = (async () => {
      const d = await chunk('m', id);
      const g = new T.BufferGeometry();
      g.setAttribute('position', new T.BufferAttribute(await gunzip(d.pos, Float32Array), 3));
      if (d.nrm) g.setAttribute('normal', new T.BufferAttribute(await gunzip(d.nrm, Int8Array), 3, true));
      if (d.uv) g.setAttribute('uv', new T.BufferAttribute(await gunzip(d.uv, Float32Array), 2));
      g.setIndex(new T.BufferAttribute(await gunzip(d.idx, Uint32Array), 1));
      d.groups.forEach((gr, i) => g.addGroup(gr[0], gr[1], i));
      if (d.skinIdx) {
        g.setAttribute('skinIndex', new T.BufferAttribute(await gunzip(d.skinIdx, Uint16Array), 4));
        g.setAttribute('skinWeight', new T.BufferAttribute(await gunzip(d.skinW, Float32Array), 4));
      }
      if (!d.nrm) g.computeVertexNormals();
      return { g, bones: d.bones, bind: d.bind };
    })();
    geoCache.set(id, p); return p;
  }
  function texture(id, srgb) {
    if (!id) return Promise.resolve(null);
    const k = id + (srgb ? 's' : 'l');
    if (texCache.has(k)) return texCache.get(k);
    const p = chunk('t', id).then(uri => new Promise(res => {
      const img = new Image();
      img.onload = () => { const t = new T.Texture(img); t.colorSpace = srgb ? T.SRGBColorSpace : T.NoColorSpace; t.flipY = true; /* Unity UV origin is bottom-left */ t.wrapS = t.wrapT = T.RepeatWrapping; t.anisotropy = 4; t.needsUpdate = true; res(t); };
      img.onerror = () => res(null); img.src = uri;
    })).catch(() => null);
    texCache.set(k, p); return p;
  }
  const lin = c => new T.Color().setRGB(c[0], c[1], c[2], T.SRGBColorSpace);
  async function material(id) {
    if (!id) return hiddenMat;
    if (matCache.has(id)) return matCache.get(id);
    const p = (async () => {
      const m = M.materials[id];
      if (!m || m.type === 'hidden') return hiddenMat;
      const [map, nrm, ao] = await Promise.all([texture(m.map, true), texture(m.normalMap, false), texture(m.aoRoot, false)]);
      let mat;
      if (m.type === 'hair') {
        mat = new T.MeshStandardMaterial({ map, normalMap: nrm, color: lin(m.tint), roughness: 1 - (m.smooth || 0.5) * 0.8, metalness: 0, side: T.DoubleSide, alphaTest: 0.18, alphaToCoverage: true, transparent: false });
        if (ao) {
          const root = lin(m.root), tint = lin(m.tint);
          mat.onBeforeCompile = sh => {
            sh.uniforms.aoRootMap = { value: ao }; sh.uniforms.rootCol = { value: root }; sh.uniforms.tipCol = { value: tint };
            sh.fragmentShader = 'uniform sampler2D aoRootMap; uniform vec3 rootCol; uniform vec3 tipCol;\n' + sh.fragmentShader.replace('#include <map_fragment>',
              `#include <map_fragment>
               vec3 aor = texture2D(aoRootMap, vMapUv).rgb;
               diffuseColor.rgb = sampledDiffuseColor.rgb * mix(tipCol, rootCol, clamp(1.0 - aor.b, 0.0, 1.0)) * mix(1.0, aor.r, 0.6);`);
          };
          mat.customProgramCacheKey = () => 'hair-ao';
        }
      } else if (m.type === 'skin') {
        mat = new T.MeshStandardMaterial({ map, normalMap: nrm, roughness: Math.max(0.35, m.rough || 0.45) + 0.15, metalness: 0 });
      } else if (m.type === 'eye') {
        mat = new T.MeshStandardMaterial({ map, roughness: 0.15, metalness: 0 });
      } else if (m.type === 'cloth') {
        const adj = m.adjust || [1, 1, 1], op = m.adjustOpacity || 0;
        mat = new T.MeshStandardMaterial({ map, normalMap: nrm, roughness: 0.85, metalness: 0, alphaTest: m.alphaTest || 0, side: m.alphaTest ? T.DoubleSide : T.FrontSide });
        const br = m.brightness ?? 1, ct = m.contrast ?? 1, tintc = lin(adj);
        mat.onBeforeCompile = sh => {
          sh.uniforms.bcAdj = { value: new T.Vector3(br, ct, op) }; sh.uniforms.bcTint = { value: tintc };
          sh.fragmentShader = 'uniform vec3 bcAdj; uniform vec3 bcTint;\n' + sh.fragmentShader.replace('#include <map_fragment>',
            `#include <map_fragment>
             vec3 c = diffuseColor.rgb; c = (c - 0.5) * bcAdj.y + 0.5; c *= bcAdj.x; c = mix(c, c * bcTint, bcAdj.z);
             diffuseColor.rgb = clamp(c, 0.0, 1.0);`);
        };
        mat.customProgramCacheKey = () => 'cloth-adj';
      } else {
        const c = m.color || [1, 1, 1, 1];
        mat = new T.MeshStandardMaterial({ map, normalMap: nrm, color: lin(c), metalness: m.metal || 0, roughness: 1 - (m.smooth ?? 0.5),
          transparent: !!m.transparent, opacity: m.transparent ? c[3] : 1, alphaTest: m.alphaTest || 0, depthWrite: !m.transparent });
        if (m.emissive && (m.emissive[0] + m.emissive[1] + m.emissive[2]) > 0) mat.emissive = lin(m.emissive);
      }
      mat.name = m.name;
      return mat;
    })();
    matCache.set(id, p); return p;
  }
  const hiddenMat = new T.MeshBasicMaterial({ visible: false });

  async function renderPrefab(pid, slotMats, socket) {
    const pf = M.prefabs[pid]; if (!pf) return null;
    const group = new T.Group(); group.name = pf.ref;
    for (let ri = 0; ri < pf.renderers.length; ri++) {
      const r = pf.renderers[ri];
      const g = await geometry(r.mesh);
      const ov = slotMats && slotMats[ri];
      const mats = await Promise.all(r.mats.map((def, si) => material((ov && ov[si]) || def)));
      let mesh;
      if (r.skinned && g.bones) {
        mesh = new T.SkinnedMesh(g.g, mats.length > 1 ? mats : mats[0]);
        const bl = g.bones.map(n => bones[n] || skeletonRoot);
        const inv = g.bind.map(a => new T.Matrix4().fromArray(a));
        mesh.bindMode = 'detached';
        mesh.bind(new T.Skeleton(bl, inv), new T.Matrix4());
        mesh.frustumCulled = false;
        group.add(mesh);
      } else {
        mesh = new T.Mesh(g.g, mats.length > 1 ? mats : mats[0]);
        let parent = group;
        for (const c of r.chain || []) { const n = new T.Group(); trs(n, c); parent.add(n); parent = n; }
        parent.add(mesh);
      }
    }
    if (socket) {
      const s = sockets[socket];
      if (s) {
        // prop roots keep the position they were authored at (e.g. glasses at head height); on a socket only
        // their orientation and scale apply
        if (pf.root) { group.quaternion.fromArray(pf.root.q); group.scale.fromArray(pf.root.s); }
        s.add(group); return group;
      }
    }
    // skinned parts: bones already carry the world transform, so keep the mesh itself at identity
    scene.add(group);
    return group;
  }

  // ---------- outfit → scene ----------
  const SOCKET = { 3: 'Ear Slot Left', 4: 'Ear Slot Right', 5: 'Eyebrow Slot Left', 6: 'Eyebrow Slot Right', 7: 'Mouth Slot',
    8: 'Nose Slot Left', 9: 'Nose Slot Mid', 10: 'Nose Slot Right', 11: 'Glasses Slot',
    12: 'Ring Slot Left Thumb', 13: 'Ring Slot Left Index', 14: 'Ring Slot Left Mid', 15: 'Ring Slot Left Ring', 16: 'Ring Slot Left Pinky',
    17: 'Ring Slot Right Thumb', 18: 'Ring Slot Right Index', 19: 'Ring Slot Right Mid', 20: 'Ring Slot Right Ring', 21: 'Ring Slot Right Pinky',
    22: 'BraceletSlot Left', 23: 'BraceletSlot Right', 29: 'CardHolderSlot', 31: 'CardHolderSlot' };

  // Body-section visibility, from the coverage level stored in each clothing record (see ASSET_REPORT).
  const LEG_INDEX = { ankle: 1, calf: 2, belowknee: 3, aboveknee: 4, thigh: 5 };
  const ARM_INDEX = { hands: 0, forearm: 1, elbow: 2, upperarm: 3, armpit: 4, shoulder: 5 };
  const sectionIndex = (ref, table) => { const n = ref.toLowerCase().replace(/[^a-z]/g, ''); for (const [k, i] of Object.entries(table)) if (n.includes(k)) return i; return null; };
  const CATI = new Map(((window.PHASMO_CATALOGUE || {}).items || []).map(i => [i.guid, i]));
  function planParts(slots) {
    // returns [{key, prefab, mats, socket}] for the outfit
    const parts = [], missing = [];
    const ch = slots.get(0), chItem = ch && M.items[ch.guid];
    const gender = chItem ? chItem.gender : 'f', num = chItem ? chItem.num : 1;
    const has = b => slots.has(b) && M.items[slots.get(b).guid];
    const cover = b => { const v = slots.get(b), c = v && CATI.get(v.guid); return c && c.cover != null ? c.cover : null; };
    const legCut = cover(28), shoeCover = cover(32), armCut = Math.min(cover(27) ?? 99, cover(26) ?? 99), hatLevel = cover(25) || 0;
    for (const [bit, v] of slots) {
      const it = M.items[v.guid];
      if (!it) { missing.push(bit); continue; }
      const om = it.optionMats && (it.optionMats[v.mat] || it.optionMats[0]);
      if (it.kind === 'character') parts.push({ key: 'c', prefab: it.prefab, mats: om });
      else if (it.kind === 'arms' || it.kind === 'legs') {
        const list = om && om[0] || [];
        it.sections.forEach((p, i) => {
          const pf = M.prefabs[p]; if (!pf) return;
          const idx = sectionIndex(pf.ref, it.kind === 'legs' ? LEG_INDEX : ARM_INDEX);
          if (idx != null && it.kind === 'legs' && ((legCut != null && idx >= legCut) || (shoeCover != null && idx <= shoeCover))) return;
          if (idx != null && it.kind === 'arms' && idx >= armCut) return;
          parts.push({ key: it.kind + i, prefab: p, mats: pf.renderers.map(r => list.slice(0, r.mats.length)) });
        });
      } else if (it.kind === 'hair') {
        // hat level: 1 -> hat hair, 2/3 -> low hat hair (beanie, trapper), otherwise normal hair
        const main = has(25) && hatLevel === 1 && it.hatPrefab ? it.hatPrefab : (has(25) && (hatLevel === 2 || hatLevel === 3) && (it.hatLowPrefab || it.hatPrefab)) || it.prefab;
        let mats = om;
        if (main !== it.prefab && om) {
          const flat = om.flat().filter(Boolean); const hairMat = flat.find(x => !/scalp/i.test(M.materials[x]?.name || '')) || flat[0];
          mats = M.prefabs[main] ? M.prefabs[main].renderers.map(r => r.mats.map(() => hairMat)) : null;
        }
        if (main) parts.push({ key: 'hair', prefab: main, mats });
        if (it.scalpPrefab) parts.push({ key: 'scalp', prefab: it.scalpPrefab, mats: [[it.scalpMats[v.mat] || it.scalpMats[0]]] });
      } else if (it.kind === 'facialhair') {
        const p = it.perHead[gender + num] || Object.values(it.perHead)[0];
        if (p) parts.push({ key: 'beard', prefab: p, mats: om });
      } else {
        const V = it.variants || {};
        let k = gender === 'f' ? '1' : '0';
        // tops: keys 0/1 are the reduced "Outer" meshes worn under outerwear, 2/3 the full top (male/female)
        if (bit === 27 && !has(26) && V[gender === 'f' ? '3' : '2']) k = gender === 'f' ? '3' : '2';
        const p = V[k] || V['0'] || Object.values(V)[0];
        if (!p) { missing.push(bit); continue; }
        const sock = it.static ? SOCKET[bit] : null;
        parts.push({ key: 's' + bit, prefab: p, mats: om, socket: sock });
      }
    }
    return { parts, missing };
  }

  async function show(slots) {
    if (!api.ready) return;
    const token = ++buildToken;
    status('Loading…');
    const chv = slots.get(0), chIt = chv && M.items[chv.guid];
    if (chIt && chIt.skeleton) setSkeleton(chIt.skeleton);
    const { parts, missing } = planParts(slots);

    const sig = p => p.prefab + '|' + JSON.stringify(p.mats) + '|' + (p.socket || '');
    const next = new Map();
    let failed = 0;
    const jobs = parts.map(async p => {
      const k = p.key, s = sig(p), old = current.get(k);
      if (old && old.userData.sig === s) { next.set(k, old); return; }
      try {
        const obj = await renderPrefab(p.prefab, p.mats, p.socket);
        if (obj) { obj.userData.sig = s; obj.visible = false; next.set(k, obj); }
      } catch (e) { failed++; console.warn('preview part', k, e); }
    });
    await Promise.all(jobs);
    if (token !== buildToken) { for (const [k, o] of next) if (current.get(k) !== o) o.removeFromParent(); return; }
    for (const o of next.values()) o.visible = true;
    for (const [k, o] of current) if (next.get(k) !== o) o.removeFromParent();
    current = next;
    status([failed ? `${failed} part(s) failed to load` : '', missing.length ? `${missing.length} item(s) have no preview model` : ''].filter(Boolean).join(' · '), failed > 0);
  }

  function view(mode) {
    if (!camera) return;
    rig.updateMatrixWorld(true);
    const head = bones['CC_Base_Head'];
    const hp = head ? new T.Vector3().setFromMatrixPosition(head.matrixWorld) : new T.Vector3(0, 1.6, 0);
    if (mode === 'portrait') { controls.target.set(0, hp.y + 0.03, 0); camera.position.set(0, hp.y + 0.06, 0.95); }
    else { controls.target.set(0, hp.y * 0.53, 0); camera.position.set(0, hp.y * 0.6, 4.1); }
    controls.update();
  }
  // Thumbnail rendered from the extracted model, for cosmetics that have no icon in the game files.
  let thumbR = null, thumbScene = null; const thumbCache = new Map();
  async function thumb(guid, opt = 0) {
    if (!api.ready) return null;
    const key = guid + ':' + opt; if (thumbCache.has(key)) return thumbCache.get(key);
    const p = (async () => {
      const it = M.items[guid]; if (!it || !it.static) return null;
      const pid = (it.variants || {})['0'] || Object.values(it.variants || {})[0]; const pf = pid && M.prefabs[pid]; if (!pf) return null;
      if (!thumbR) {
        thumbR = new T.WebGLRenderer({ antialias: true, alpha: true, preserveDrawingBuffer: true }); thumbR.setSize(192, 192); thumbR.outputColorSpace = T.SRGBColorSpace;
        thumbR.toneMapping = T.ACESFilmicToneMapping;
        thumbScene = new T.Scene(); thumbScene.environment = scene.environment;
        const l = new T.DirectionalLight(0xffffff, 1.6); l.position.set(1, 2, 3); thumbScene.add(l, new T.HemisphereLight(0xffffff, 0x333333, 0.8));
      }
      const g = new T.Group(); const om = it.optionMats && (it.optionMats[opt] || it.optionMats[0]);
      for (let ri = 0; ri < pf.renderers.length; ri++) {
        const r = pf.renderers[ri], geo = await geometry(r.mesh);
        const mats = await Promise.all(r.mats.map((d, si) => material((om && om[ri] && om[ri][si]) || d)));
        let parent = g; for (const c of r.chain || []) { const n = new T.Group(); trs(n, c); parent.add(n); parent = n; }
        parent.add(new T.Mesh(geo.g, mats.length > 1 ? mats : mats[0]));
      }
      thumbScene.add(g); g.updateMatrixWorld(true);
      const box = new T.Box3().setFromObject(g), c = box.getCenter(new T.Vector3()), r = box.getSize(new T.Vector3()).length() / 2 || 0.05;
      const cam = new T.PerspectiveCamera(30, 1, r / 100, r * 100); cam.position.copy(c).add(new T.Vector3(0.6, 0.45, 1).normalize().multiplyScalar(r * 3.4)); cam.lookAt(c);
      thumbR.render(thumbScene, cam); const url = thumbR.domElement.toDataURL('image/png'); thumbScene.remove(g);
      return url;
    })().catch(() => null);
    thumbCache.set(key, p); return p;
  }
  function snapshot() { return renderer ? renderer.domElement.toDataURL('image/png') : null; }

  Object.assign(api, { thumb, _debug: () => ({ T, scene, camera, bones, current, rig, controls }), init, show, view, snapshot, planParts, get manifest() { return M; } });
  window.PCCViewer = api;
})();
