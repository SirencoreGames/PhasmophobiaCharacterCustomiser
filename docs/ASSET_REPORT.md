# Character asset extraction and rendering report (Build 2)

## Outcome

The preferred option, a **real-time 3D preview built from the game's own assets**, is implemented. It uses a locally bundled Three.js (r170) and runs from `file://` with no server, no CDN and no network access. The SVG figure has been removed. Without a preview pack, the app says so; it never shows a substitute drawing.

## Where the assets are

| Data | Location | Notes |
|---|---|---|
| Cosmetic definitions (169) | `sharedassets0.assets`, MonoBehaviours | IL2CPP build, no type trees; decoded from the raw byte stream (`catparse.py`) |
| Resources path table (4,930 paths) | `globalgamemanagers` → `ResourceManager` | Maps `Rig/…`, `Arms/Mesh/…`, `Accessories/…` paths to objects in `resources.assets` |
| Meshes, materials, textures, icons, prefabs | `resources.assets` (860 MB) + `resources.assets.resS` (8 GB) | 738 meshes, 1,465 materials, 3,661 textures, 692 sprites |
| Skeletons | Head prefabs (`Female_Head_05`, `Male_Head_01`…), each a full 107-transform CC3 rig in rest pose | One per investigator; humanoid Avatars per character (`Female_5Avatar`…) confirm per-character rigs |
| Sockets (ears, eyebrows, nose L/M/R, mouth, glasses, hat, 10 ring slots, bracelets, card holder) | `PCPlayer` prefab, parented to skeleton bones | `PCPlayer`'s own bones are stored in an animated pose (bent knees, hands forward), so only its sockets are used |

The supplied `sharedassets0.assets` and `resources.resource` did not contain any of this. It was obtained by reading an installed copy of the game, with read-only access.

## How a character is assembled (all from asset data)

| Part | Source in the record | Assembly |
|---|---|---|
| Character (slot 0) | head prefab name; 15 materials per option (normal / dead) | Six renderers in the record's order: body 4, eye 4, occlusion 2, tear line 2, teeth 2, tongue 1. Checked against the prefab for all 12 heads; one record (Male 6) lists an extra 2-slot renderer, which is ignored. |
| Arms (34) / legs (33) | Resources paths of body sections (hands, forearm, elbow, upper arm, armpit, shoulders / ankle, calf, below knee, above knee, thigh); materials per option | Sections hidden by clothing coverage (below) |
| Hair (2) | prefab names: main, hat, low hat, scalp; per option the scalp material plus a material per renderer slot | Exact per-slot materials, so colour is exact |
| Facial hair (35) | one prefab per head (`Rig/Beard_Female_Head_05`…) | Picked by the character's head number |
| Clothing (25–28, 32) | `(key, path)` prefab variants: 0 male, 1 female; tops also 2/3 | Tops: keys 0/1 are reduced "Outer" meshes worn under outerwear (539 vs 2,452 vertices), 2/3 the full top |
| Props (piercings, rings, glasses, card holder, charm) | prop prefab, materials per option | Attached to the `PCPlayer` socket for the slot bit |

The **coverage level** is stored after each clothing record's prefab list:

| Item type | Coverage values |
|---|---|
| Trousers | 1 full length … 5 above-knee shorts → leg sections at or above that index are hidden |
| Shoes | 1 covers the ankle |
| Tops / outerwear | 1 long sleeves, 3 T-shirt, 5 tank top → arm sections at or above that index are hidden |
| Hats | 1 → the hairstyle's "hat" variant, 2–3 → its "low" variant |

## Skeleton, binding and cross-character compatibility

- All rigs (heads, hair, clothing, body sections) share the CC3 bone naming (`CC_Base_Head`…). The preview builds the selected investigator's skeleton from their head prefab, in rest pose, and binds every skinned piece to it **by bone name with the piece's own bind poses**, which is how Unity combines skinned meshes onto one rig.
- That is why cross-character hairstyles work without invented offsets. Grace's hair carries its own bind pose relative to `CC_Base_Head`, so it follows Meg's head, wherever Meg's skeleton puts it.
- Coordinates are converted from Unity's left-handed space by mirroring X (positions, normals, bind poses, quaternions `(x, −y, −z, w)`, triangle winding).
- **Neutral pose:** the rest pose is a CC3 A-pose. Only the upper arms are lowered (to about 12° from vertical), and only when measured above 35°. Nothing else is posed.

## Materials

The game uses custom shader graphs. The preview maps their documented inputs onto Three.js standard materials:

| Shader family | Inputs used |
|---|---|
| Skin | `_Base_Color_Map`, `_Normal_Map` |
| Hair | `_Hair_Base_Color` + `_Hair_Alpha_Map` (combined RGBA), `_Hair_AO_ID_Root`, `_Base_Color_Tint`, `_Root_Color` |
| Clothing | `_Base_Color`, `_Normal`, `_BC_brightness`, `_BC_Contrast`, `_Base_Color_Adjust` |
| Eyes | `_Eyeball_Color` composited with `_Iris_Texture` at `_Iris_Scale` |
| URP Lit (props) | `_BaseMap`, `_BaseColor`, `_Metallic`, `_Smoothness`, `_Surface`, `_Cutoff` |

Lighting is neutral: a room environment map plus key and rim lights, with ACES tone mapping. Specialised effects (skin subsurface scattering, anisotropic hair highlights, fabric fuzz, detail textures) are not reproduced, so surfaces look slightly flatter than in-game.

## Thumbnails

Icons are taken straight from the game's sprites and textures for every cosmetic whose definition names one (characters, hairstyles, clothing, piercings, jewellery, glasses, hats, charms). Props with no icon in the game files (e.g. Ring Leaf) get a thumbnail rendered from their extracted model at runtime. Arms and legs are character parts rather than selectable cosmetics, and have no icons in-game either.

## Redistribution

The pack contains Kinetic Games' assets, so it should **not** be redistributed. The shareable app ships without `pack/`. Each user runs `tools\extract_assets.bat` once: it locates Phasmophobia through Steam's library list, reads the game files, and writes `pack/` next to the app in a few minutes. The pack is about 115 MB, as `.js` chunks with WebP textures and gzip-compressed meshes, loaded on demand.

## Known gaps

- **Bracelets (2) and makeup (2)** have no model prefab in their records. The game applies them another way (probably through the head or arm materials), so they are not shown in the preview.
- **Eye/ear side:** the physical side of "Ear 1/2", "Nose 1/3" and the ring finger order are mapped to the `PCPlayer` sockets in left-then-right order. Not verified in-game.
- **Hat levels 3–4** (trapper hat, Easter mask) use the "low" hat-hair variant or normal hair; the exact in-game rule is unconfirmed.
- **Shader fidelity:** see Materials. The colours and textures are the game's; lighting response is approximate.
