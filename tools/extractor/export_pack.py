"""Export the Character Customiser preview pack from the user's installed Phasmophobia.

Reads (never writes) globalgamemanagers, resources.assets(.resS) and sharedassets0.assets,
and writes ./out/pack: manifest.js, m/*.js (meshes), t/*.js (textures), icons.js.
Everything is derived from game data; nothing is invented. Coordinates are converted from
Unity's left-handed space to three.js' right-handed space by mirroring X.
"""
import base64, gzip, io, json, math, os, re, struct, sys, time, traceback
import numpy as np
from PIL import Image
import UnityPy
from UnityPy.helpers.MeshHelper import MeshHandler
from catparse import parse_record, structure

TEX_COLOR_MAX = {'hair': 1024, 'skin_head': 1024}
DEF_TEX = 512


class Exporter:
    def __init__(self, data, out, log):
        self.data, self.out, self.log = data, out, log
        self.issues = []
        os.makedirs(os.path.join(out, 'm'), exist_ok=True)
        os.makedirs(os.path.join(out, 't'), exist_ok=True)

    # ---------------- loading & indexes ----------------
    def load(self):
        t0 = time.time()
        self.env = UnityPy.load(os.path.join(self.data, 'globalgamemanagers'),
                                os.path.join(self.data, 'resources.assets'),
                                os.path.join(self.data, 'sharedassets0.assets'))
        for k, f in self.env.files.items():
            lk = k.lower().replace('\\', '/')
            if lk.endswith('/resources.assets') or lk == 'resources.assets': self.rf = f
            if lk.endswith('sharedassets0.assets'): self.sf = f
            if lk.endswith('globalgamemanagers'): self.gf = f
        self.O = self.rf.objects
        self.log('env', round(time.time() - t0, 1))
        # Resources path table (ResourceManager lives in globalgamemanagers)
        rm = [o for o in self.gf.objects.values() if o.type.name == 'ResourceManager'][0].read()
        ext = [e.path.lower() for e in self.gf.externals]
        self.cont = {}
        for path, pp in rm.m_Container:
            fid = pp.m_FileID
            if fid and ext[fid - 1].endswith('resources.assets'):
                self.cont.setdefault(path.lower(), []).append(pp.m_PathID)
        self.tf, self.goname, self.go2tf, self.child = {}, {}, {}, {}
        self.comps = {}
        for pid, o in self.O.items():
            tn = o.type.name
            if tn == 'Transform':
                d = o.read()
                self.tf[pid] = d; self.go2tf[d.m_GameObject.m_PathID] = pid
                self.child.setdefault(d.m_Father.m_PathID, []).append(pid)
            elif tn == 'GameObject':
                try: self.goname[pid] = o.peek_name()
                except Exception: self.goname[pid] = ''
        self.name = {pid: self.goname.get(d.m_GameObject.m_PathID, '') for pid, d in self.tf.items()}
        self.rend_by_go = {}
        for pid, o in self.O.items():
            if o.type.name in ('SkinnedMeshRenderer', 'MeshRenderer', 'MeshFilter'):
                d = o.read(); self.rend_by_go.setdefault(d.m_GameObject.m_PathID, {})[o.type.name] = d
        self.roots_by_name = {}
        for pid, d in self.tf.items():
            if d.m_Father.m_PathID == 0:
                self.roots_by_name.setdefault(self.name[pid], []).append(pid)
        self.mat_by_name = {}
        for pid, o in self.O.items():
            if o.type.name == 'Material':
                try: self.mat_by_name.setdefault(o.peek_name(), []).append(pid)
                except Exception: pass
        self.log('indexes', len(self.tf), 'transforms', len(self.cont), 'resource paths')

    # ---------------- resolution helpers ----------------
    def obj(self, pid):
        return self.O.get(pid)

    def resolve_prefab(self, ref):
        """Resources path or root GameObject name -> root transform pid."""
        for pid in self.cont.get(ref.lower(), []):
            o = self.obj(pid)
            if o and o.type.name == 'GameObject' and pid in self.go2tf:
                return self.go2tf[pid]
        cands = self.roots_by_name.get(ref) or self.roots_by_name.get(ref.split('/')[-1]) or []
        # prefer a root that has renderers below it
        for c in cands:
            if self.renderers(c):
                return c
        return cands[0] if cands else None

    def resolve_material(self, ref):
        if not ref: return None
        for pid in self.cont.get(ref.lower(), []):
            o = self.obj(pid)
            if o and o.type.name == 'Material': return pid
        c = self.mat_by_name.get(ref.split('/')[-1])
        return c[0] if c else None

    def resolve_texture(self, ref):
        for pid in self.cont.get(ref.lower(), []):
            o = self.obj(pid)
            if o and o.type.name in ('Sprite', 'Texture2D'): return pid
        return None

    def renderers(self, root, skip_lods=True):
        """Renderers below root in hierarchy order, LOD1+/LOD2 duplicates removed."""
        out = []
        def walk(t):
            n = self.name.get(t, '')
            if skip_lods and re.search(r'(_|\b)LOD[1-9]$', n, re.I):
                return
            go = self.tf[t].m_GameObject.m_PathID
            r = self.rend_by_go.get(go, {})
            if 'SkinnedMeshRenderer' in r:
                out.append((t, 'skinned', r['SkinnedMeshRenderer']))
            elif 'MeshRenderer' in r and 'MeshFilter' in r:
                out.append((t, 'static', r['MeshRenderer'], r['MeshFilter']))
            for c in self.child.get(t, []):
                walk(c)
        walk(root)
        return out

    def path_from_root(self, t):
        out = []
        while t and t in self.tf:
            out.append(self.name[t]); t = self.tf[t].m_Father.m_PathID
        return out[::-1]

    # ---------------- skeleton ----------------
    def export_skeleton(self):
        """Player skeleton in its authored rest pose.

        PCPlayer (the in-game player prefab) holds every cosmetic socket, but its bones are stored in
        an animated pose. The same CC3 skeleton appears in rest pose in the standalone character rigs;
        PCPlayer's bone proportions match the male rig (all characters are skinned onto it in game),
        so rest transforms come from Male_Head_01's skeleton and sockets from PCPlayer."""
        def bone_root(root):
            st = [root]
            while st:
                t = st.pop()
                if self.name[t] == 'CC_Base_BoneRoot': return t
                st.extend(self.child.get(t, []))
        def conv(d):
            p, q, s = d.m_LocalPosition, d.m_LocalRotation, d.m_LocalScale
            return dict(p=[-p.x, p.y, p.z], q=[q.x, -q.y, -q.z, q.w], s=[s.x, s.y, s.z])
        pc = bone_root(self.roots_by_name['PCPlayer'][0])
        rest_root_name = 'Male_Head_01'
        rr = bone_root(self.roots_by_name[rest_root_name][0])
        rest = {}
        st = [rr]
        while st:
            t = st.pop(); rest.setdefault(self.name[t], conv(self.tf[t])); st.extend(self.child.get(t, []))
        bones, sockets, index, from_rest = [], {}, {}, 0
        def walk(t, parent):
            nonlocal from_rest
            n = self.name[t]
            rec = dict(name=n, parent=parent, **(rest.get(n) or conv(self.tf[t])))
            if n.startswith('CC_Base') or n.startswith('RL_'):
                from_rest += n in rest
                index[n] = len(bones); bones.append(rec)
                for c in self.child.get(t, []): walk(c, index[n])
            else:
                rec.update(conv(self.tf[t])); rec['parentName'] = bones[parent]['name'] if parent is not None else None
                sockets[n] = rec
        walk(pc, None)
        chain = []
        t = self.tf[rr].m_Father.m_PathID
        while t and t in self.tf:
            chain.append(dict(name=self.name[t], **conv(self.tf[t]))); t = self.tf[t].m_Father.m_PathID
        self.skel = dict(bones=bones, sockets=sockets, rootChain=chain[::-1], restSource=rest_root_name)
        self._bone_root, self._conv = bone_root, conv
        self.log('skeleton', len(bones), 'bones', from_rest, 'from rest rig', len(sockets), 'sockets')

    # ---------------- meshes ----------------
    def b64gz(self, arr):
        return base64.b64encode(gzip.compress(np.ascontiguousarray(arr).tobytes(), 6)).decode()

    def export_mesh(self, mesh_pptr, bones_pids=None):
        mid = mesh_pptr.m_PathID
        if mesh_pptr.m_FileID != 0 or not mid: return None
        key = f'm{mid}'
        if key in self.meshes: return key
        m = self.obj(mid).read()
        h = MeshHandler(m); h.process()
        V = np.array(h.m_Vertices, dtype=np.float32).reshape(-1, 3)
        if not len(V): return None
        V[:, 0] *= -1
        N = np.array(h.m_Normals or [], dtype=np.float32)
        N = N.reshape(len(V), -1)[:, :3].copy() if N.size and N.size % len(V) == 0 else np.zeros((0, 3), np.float32)
        if len(N): N[:, 0] *= -1
        UV = np.array(h.m_UV0 or [], dtype=np.float32).reshape(-1, 2)
        tris = h.get_triangles()
        idx, groups, start = [], [], 0
        for sub in tris:
            a = np.array(sub, dtype=np.uint32).reshape(-1, 3)[:, [0, 2, 1]]  # flip winding
            idx.append(a.reshape(-1)); groups.append([start, a.size]); start += a.size
        I = np.concatenate(idx) if idx else np.zeros(0, np.uint32)
        out = dict(n=len(V), groups=groups, pos=self.b64gz(V), idx=self.b64gz(I.astype(np.uint32)),
                   name=m.m_Name)
        if len(N) == len(V): out['nrm'] = self.b64gz(np.clip(N * 127, -127, 127).astype(np.int8))
        if len(UV) == len(V): out['uv'] = self.b64gz(UV)
        if h.m_BoneIndices and bones_pids is not None:
            BI = np.array(h.m_BoneIndices, dtype=np.int32).reshape(len(V), -1)[:, :4]
            if BI.shape[1] < 4: BI = np.pad(BI, ((0, 0), (0, 4 - BI.shape[1])))
            if h.m_BoneWeights:
                BW = np.array(h.m_BoneWeights, dtype=np.float32).reshape(len(V), -1)[:, :4]
                if BW.shape[1] < 4: BW = np.pad(BW, ((0, 0), (0, 4 - BW.shape[1])))
            else:  # single-bone skinning: Unity omits the weight channel
                BW = np.zeros((len(V), 4), np.float32); BW[:, 0] = 1
                BI[:, 1:] = 0
            s = BW.sum(1, keepdims=True); s[s == 0] = 1; BW = BW / s
            out['skinIdx'] = self.b64gz(BI.astype(np.uint16))
            out['skinW'] = self.b64gz(BW.astype(np.float32))
            out['bones'] = [self.name.get(b, '') for b in bones_pids]
            S = np.diag([-1, 1, 1, 1]).astype(np.float64)
            binds = []
            for bp in m.m_BindPose:
                M = np.array([[bp.e00, bp.e01, bp.e02, bp.e03], [bp.e10, bp.e11, bp.e12, bp.e13],
                              [bp.e20, bp.e21, bp.e22, bp.e23], [bp.e30, bp.e31, bp.e32, bp.e33]], dtype=np.float64)
                M = S @ M @ S
                binds.append([round(float(x), 7) for x in M.T.reshape(-1)])  # column-major for three.js
            out['bind'] = binds
        with open(os.path.join(self.out, 'm', key + '.js'), 'w') as f:
            f.write(f'PCC.def({json.dumps(key)},{json.dumps(out, separators=(",", ":"))});\n')
        self.meshes[key] = dict(n=len(V), name=m.m_Name)
        return key

    # ---------------- textures ----------------
    def tex_image(self, pid):
        o = self.obj(pid)
        if not o: return None
        d = o.read()
        if o.type.name == 'Sprite':
            return d.image
        return d.image

    def save_tex(self, key, img, maxdim, fmt='webp', q=86):
        if key in self.textures: return key
        img = img.copy()
        if max(img.size) > maxdim:
            img.thumbnail((maxdim, maxdim), Image.LANCZOS)
        buf = io.BytesIO()
        img.save(buf, 'WEBP', quality=q, method=4)
        uri = 'data:image/webp;base64,' + base64.b64encode(buf.getvalue()).decode()
        with open(os.path.join(self.out, 't', key + '.js'), 'w') as f:
            f.write(f'PCC.def({json.dumps(key)},{json.dumps(uri)});\n')
        self.textures[key] = dict(w=img.size[0], h=img.size[1])
        return key

    def tex(self, pptr, maxdim=DEF_TEX, kind='c'):
        if not pptr or pptr[0] != 0 or not pptr[1]: return None
        key = f't{pptr[1]}{kind}{maxdim}'
        if key in self.textures: return key
        try:
            img = self.tex_image(pptr[1])
            if img is None: return None
            img = img.convert('RGBA' if kind == 'a' else 'RGB')
            return self.save_tex(key, img, maxdim)
        except Exception as e:
            self.issues.append(f'texture {pptr[1]}: {e}'); return None

    # ---------------- materials ----------------
    def export_material(self, pid):
        if pid is None: return None
        key = f'x{pid}'
        if key in self.materials: return key
        o = self.obj(pid)
        if o is None or o.type.name != 'Material': return None
        d = o.read(); sp = d.m_SavedProperties
        T = {k: (v.m_Texture.m_FileID, v.m_Texture.m_PathID) for k, v in sp.m_TexEnvs}
        C = {k: [v.r, v.g, v.b, v.a] for k, v in sp.m_Colors}
        F = {k: v for k, v in sp.m_Floats}
        name = d.m_Name
        mat = dict(name=name)
        lname = name.lower()
        if 'full transparent' in lname:
            mat['type'] = 'hidden'
        elif '_Hair_Base_Color' in T:
            mat['type'] = 'hair'
            bc = T.get('_Hair_Base_Color'); al = T.get('_Hair_Alpha_Map')
            mat['map'] = self.hair_tex(bc, al)
            mat['aoRoot'] = self.tex(T.get('_Hair_AO_ID_Root'), 512)
            mat['normalMap'] = self.tex(T.get('_Normal_Map'), 512, 'n')
            mat['tint'] = C.get('_Base_Color_Tint', [1, 1, 1, 1])[:3]
            mat['root'] = C.get('_Root_Color', [0, 0, 0, 0])[:3]
            mat['spec'] = C.get('_Specular_Color', [0.1, 0.1, 0.1, 0])[:3]
            mat['smooth'] = F.get('_Smoothness', 0.5)
        elif '_Base_Color_Map' in T:
            mat['type'] = 'skin'
            big = 1024 if 'head' in lname else 512
            mat['map'] = self.tex(T.get('_Base_Color_Map'), big)
            mat['normalMap'] = self.tex(T.get('_Normal_Map'), 512, 'n')
            mat['rough'] = F.get('_Main_Spec_Roughness', 0.45)
        elif '_Eyeball_Color' in T:
            mat['type'] = 'eye'
            mat['map'] = self.eye_tex(T.get('_Eyeball_Color'), T.get('_Iris_Texture'), F.get('_Iris_Scale', 2.0), F.get('_Iris_mult', 1.0))
        elif '_Base_Color' in T:
            mat['type'] = 'cloth'
            op = F.get('_USE_OPACITY', 0) >= 0.5
            mat['map'] = self.tex(T.get('_Base_Color'), 512, 'a' if op else 'c')
            mat['normalMap'] = self.tex(T.get('_Normal'), 512, 'n')
            adj = C.get('_Base_Color_Adjust', [1, 1, 1, 0])
            mat['adjust'] = adj[:3]; mat['adjustOpacity'] = F.get('_BC_Color_Adjust_Opacity', 0)
            mat['brightness'] = F.get('_BC_brightness', 1.0); mat['contrast'] = F.get('_BC_Contrast', 1.0)
            mat['alphaTest'] = F.get('_Alpha_Clip_Threshold', 0.5) if op else 0
        else:
            mat['type'] = 'std'
            base = T.get('_BaseMap') or T.get('_MainTex') or T.get('_BaseColorMap')
            transparent = F.get('_Surface', 0) >= 0.5
            clip = F.get('_AlphaClip', 0) >= 0.5
            mat['map'] = self.tex(base, 512, 'a' if (transparent or clip) else 'c')
            mat['normalMap'] = self.tex(T.get('_BumpMap') or T.get('_NormalMap'), 512, 'n')
            mat['color'] = (C.get('_BaseColor') or C.get('_Color') or [1, 1, 1, 1])
            mat['metal'] = F.get('_Metallic', 0); mat['smooth'] = F.get('_Smoothness', F.get('_Glossiness', 0.5))
            mat['transparent'] = transparent; mat['alphaTest'] = F.get('_Cutoff', 0.5) if clip else 0
            mat['emissive'] = C.get('_EmissionColor', [0, 0, 0, 1])[:3]
        self.materials[key] = {k: v for k, v in mat.items() if v is not None}
        return key

    def hair_tex(self, bc, al):
        if not bc or bc[0] != 0: return None
        key = f'h{bc[1]}_{al[1] if al else 0}'
        if key in self.textures: return key
        try:
            img = self.tex_image(bc[1]).convert('RGBA')
            if al and al[0] == 0 and al[1]:
                a = self.tex_image(al[1]).convert('L').resize(img.size)
                img.putalpha(a)
            return self.save_tex(key, img, 1024)
        except Exception as e:
            self.issues.append(f'hair texture {bc}: {e}'); return None

    def eye_tex(self, sclera, iris, scale, mult):
        if not sclera or sclera[0] != 0: return None
        key = f'e{sclera[1]}_{iris[1] if iris else 0}'
        if key in self.textures: return key
        try:
            base = self.tex_image(sclera[1]).convert('RGB').resize((512, 512))
            if iris and iris[0] == 0 and iris[1]:
                ir = self.tex_image(iris[1]).convert('RGB')
                size = max(8, int(512 / max(scale, 1e-3)))
                ir = ir.resize((size, size), Image.LANCZOS)
                ir = Image.eval(ir, lambda v: min(255, int(v * mult)))
                mask = Image.new('L', (size, size), 0)
                from PIL import ImageDraw
                ImageDraw.Draw(mask).ellipse((0, 0, size - 1, size - 1), fill=255)
                base.paste(ir, ((512 - size) // 2, (512 - size) // 2), mask)
            return self.save_tex(key, base, 512)
        except Exception as e:
            self.issues.append(f'eye texture: {e}'); return None

    # ---------------- prefabs ----------------
    def export_prefab(self, ref, reorder=None):
        root = self.resolve_prefab(ref) if isinstance(ref, str) else ref
        if root is None:
            self.issues.append(f'prefab not found: {ref}'); return None
        key = f'p{root}'
        if key in self.prefabs: return key
        rs = self.renderers(root)
        if reorder:
            order = {n: i for i, n in enumerate(reorder)}
            rs.sort(key=lambda r: order.get(self.name[r[0]], 99))
        out = []
        for r in rs:
            t = r[0]
            if r[1] == 'skinned':
                smr = r[2]
                mesh = self.export_mesh(smr.m_Mesh, [b.m_PathID for b in smr.m_Bones])
                if not mesh: continue
                out.append(dict(node=self.name[t], skinned=True, mesh=mesh,
                                mats=[self.export_material(m.m_PathID if m.m_FileID == 0 else None) for m in smr.m_Materials]))
            else:
                mr, mf = r[2], r[3]
                mesh = self.export_mesh(mf.m_Mesh, None)
                if not mesh: continue
                # local transform of this node relative to the prefab root (unity -> three)
                chain = []
                tt = t
                while tt and tt != root:
                    d = self.tf[tt]; p, q, s = d.m_LocalPosition, d.m_LocalRotation, d.m_LocalScale
                    chain.append(dict(p=[-p.x, p.y, p.z], q=[q.x, -q.y, -q.z, q.w], s=[s.x, s.y, s.z]))
                    tt = d.m_Father.m_PathID
                out.append(dict(node=self.name[t], skinned=False, mesh=mesh, chain=chain[::-1],
                                mats=[self.export_material(m.m_PathID if m.m_FileID == 0 else None) for m in mr.m_Materials]))
        d = self.tf[root]; p, q, sc = d.m_LocalPosition, d.m_LocalRotation, d.m_LocalScale
        self.prefabs[key] = dict(ref=ref if isinstance(ref, str) else self.name[root], renderers=out,
                                 root=dict(p=[-p.x, p.y, p.z], q=[q.x, -q.y, -q.z, q.w], s=[sc.x, sc.y, sc.z]))
        return key

    # ---------------- items ----------------
    def run(self, catalogue_guids, icon_paths=None):
        icon_paths = icon_paths or {}
        self.meshes, self.textures, self.materials, self.prefabs, self.items, self.icons, self.skeletons = {}, {}, {}, {}, {}, {}, {}
        self.load()
        self.export_skeleton()
        recs = []
        for pid, o in self.sf.objects.items():
            if o.type.name != 'MonoBehaviour': continue
            b = o.get_raw_data()
            try:
                r = parse_record(b)
            except Exception:
                r = None
            if r and r['guid'] in catalogue_guids:
                strs = []
                for m in re.finditer(rb'([\x03-\x7f])\x00\x00\x00', b):
                    L = m.group(1)[0]; sb = b[m.end():m.end() + L]
                    if len(sb) == L and all(32 <= c < 127 for c in sb): strs.append(sb.decode())
                r['raw_strings'] = ([icon_paths[r['guid']]] if icon_paths.get(r['guid']) else []) + strs
                recs.append(r)
        self.log('records', len(recs))
        HEAD_ORDER = ['CC_Base_Body', 'CC_Base_Eye', 'CC_Base_EyeOcclusion', 'CC_Base_TearLine', 'CC_Base_Teeth', 'CC_Base_Tongue']
        for n, r in enumerate(recs):
            try:
                self.export_item(r, HEAD_ORDER)
            except Exception as e:
                self.issues.append(f"item {r['id']}: {e!r}"); traceback.print_exc()
            if n % 10 == 0: self.log('items', n, '/', len(recs), 'meshes', len(self.meshes), 'textures', len(self.textures))
            # icon
            for s in r['raw_strings']:
                pid = self.resolve_texture(s)
                if pid:
                    try:
                        img = self.tex_image(pid).convert('RGBA')
                        img.thumbnail((256, 256), Image.LANCZOS)
                        buf = io.BytesIO(); img.save(buf, 'WEBP', quality=88)
                        self.icons[r['guid']] = 'data:image/webp;base64,' + base64.b64encode(buf.getvalue()).decode()
                    except Exception as e:
                        self.issues.append(f"icon {r['id']}: {e}")
                    break
        self.write()

    def mats_for(self, option):
        return [[self.export_material(self.resolve_material(m)) for m in rend] for rend in option['renderers']]

    def export_item(self, r, HEAD_ORDER):
        st = structure(r); kind = st['kind']
        item = dict(id=r['id'], kind=kind, slots=r['slots'])
        opts = r['options']
        if kind == 'character':
            # each investigator's head prefab carries their own full CC3 skeleton in rest pose
            hr = self.resolve_prefab(st['head'])
            br = self._bone_root(hr) if hr else None
            if br:
                rest, stck = {}, [br]
                while stck:
                    t = stck.pop(); n = self.name[t]
                    if n.startswith('CC_Base'): rest.setdefault(n, self._conv(self.tf[t]))
                    stck.extend(self.child.get(t, []))
                self.skeletons[st['head']] = dict(rest=rest)
                item['skeleton'] = st['head']
            item['gender'] = 'f' if st['head'].startswith('Female') else 'm'
            item['num'] = int(re.findall(r'\d+', st['head'])[-1])
            item['prefab'] = self.export_prefab(st['head'], reorder=HEAD_ORDER)
            item['optionMats'] = [self.mats_for(o) for o in opts]
            got = [len(x['mats']) for x in self.prefabs[item['prefab']]['renderers']] if item['prefab'] else []
            want = [len(x) for x in opts[0]['renderers']] if opts else []
            if got != want: self.issues.append(f"{r['id']}: head slots {got} != record {want}")
        elif kind in ('arms', 'legs'):
            item['sections'] = [p for p in (self.export_prefab(s) for s in st['sections']) if p]
            item['optionMats'] = [self.mats_for(o) for o in opts]
        elif kind == 'hair':
            pf = st['prefabs']
            item['prefab'] = self.export_prefab(pf[0]) if pf else None
            item['hatPrefab'] = self.export_prefab(pf[1]) if len(pf) > 1 else None
            item['hatLowPrefab'] = self.export_prefab(pf[2]) if len(pf) > 2 else None
            item['scalpPrefab'] = self.export_prefab(pf[3]) if len(pf) > 3 else None
            item['optionMats'] = [self.mats_for(o) for o in opts]
            item['scalpMats'] = [self.export_material(self.resolve_material(o['pre'][0])) if o['pre'] else None for o in opts]
            if item['prefab']:
                got = [len(x['mats']) for x in self.prefabs[item['prefab']]['renderers']]
                want = [len(x) for x in opts[0]['renderers']] if opts else []
                if got != want: self.issues.append(f"{r['id']}: hair slots {got} != record {want}")
        elif kind == 'facialhair':
            item['perHead'] = {}
            for p in st['prefabs']:
                m = re.search(r'(Male|Female)_Head_0?(\d+)', p)
                if m: item['perHead'][f"{m.group(1)[0].lower()}{int(m.group(2))}"] = self.export_prefab(p)
            item['optionMats'] = [self.mats_for(o) for o in opts]
        else:
            item['variants'] = {}
            for k, path in st.get('variants', []):
                p = self.export_prefab(path)
                if p: item['variants'][str(k)] = p
            item['optionMats'] = [self.mats_for(o) for o in opts]
            if kind == 'accessory' and item['variants']:
                item['static'] = all(not x['skinned'] for v in item['variants'].values() for x in self.prefabs[v]['renderers'])
        item['swatches'] = [o['rgba'] for o in opts]
        self.items[r['guid']] = item

    def write(self):
        man = dict(version=1, generated=time.strftime('%Y-%m-%d %H:%M'), skeleton=self.skel, skeletons=self.skeletons, items=self.items,
                   prefabs=self.prefabs, materials=self.materials, meshes=self.meshes, textures=self.textures,
                   issues=self.issues[:500])
        with open(os.path.join(self.out, 'manifest.js'), 'w') as f:
            f.write('window.PCC_MANIFEST=' + json.dumps(man, separators=(',', ':')) + ';\n')
        with open(os.path.join(self.out, 'icons.js'), 'w') as f:
            f.write('window.PCC_ICONS=' + json.dumps(self.icons, separators=(',', ':')) + ';\n')
        self.log('written', len(self.items), 'items', len(self.prefabs), 'prefabs', len(self.meshes), 'meshes',
                 len(self.textures), 'textures', len(self.icons), 'icons', len(self.issues), 'issues')
