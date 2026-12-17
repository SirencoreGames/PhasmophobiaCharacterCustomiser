# Hair colour investigation report (Build 2)

## Summary

- **Save data:** hair colour is stored only as `materialOption` on the hair entry of `LocalPlayerOutfit.value.Items`, in slot bit 2 (`low: 4, high: 0`). The index is zero-based: 0 Black, 1 Blonde, 2 Brown, 3 Ginger (the "Red" reference), 4 Grey (the "White" reference). Changing the colour never changes the hairstyle GUID or any other byte.
- **Build 1 save pipeline:** already wrote colour correctly. Driven through the app's own controls, it produced output byte-identical (after decryption) to each in-game reference save.
- **What was actually wrong** (all fixed):
  1. *Wrong labels on Grace's hairstyle (F3):* the controls read "Black, Option 2, Brown, Option 4, Grey". Build 1's heuristic label extraction failed on that record, so Blonde and Ginger were unlabelled.
  2. *Colour reset on hairstyle change:* switching hairstyles reset the colour to index 0 (Black).
  3. *Preview didn't show real colours:* the SVG preview approximated colours and did not resemble the game.

## Reference save analysis

| Reference file | Character (slot 0) | Hairstyle (slot 2) | `materialOption` |
|---|---|---|---|
| SaveFileBlack | `fd72acb7…` Female 5 (Meg) | `747cc876…` Hair style F5 | 0 |
| SaveFileBlonde | same | same | 1 |
| SaveFileBrown | same | same | 2 |
| SaveFileRed | same | same | 3 |
| SaveFileWhite | same | same | 4 |

Method: decrypted all five (ES3 AES-128-CBC), then ran a full-text diff of every pair. Each pair differs in **exactly one line**: the hair entry's `"materialOption" : N`.

- The hairstyle GUID does not change with colour.
- No other outfit entry changes (27 entries in every file), and nothing else in the appearance data changes either. `legacyColour`, `legacyBackground`, `legacyAccent` and `PlayerWardrobe` are all identical.
- The value is a bare integer, never a string.

## Is the ordering consistent across hairstyles and characters?

The order comes from the game's cosmetic definitions in `sharedassets0.assets`, decoded with `tools/extractor/catparse.py`. In all 12 hairstyle records, the options run Black, Blonde, Brown, Ginger, Grey. Each option names its own materials (e.g. F03 option 1 = `M_Female_03_Hair-Ponytail_Blonde`, `M_Female_03_Hair_Blonde`, … `M_Female_01_Hair_Scalp_Blonde`), so the order is confirmed by name, not assumed. The bald hairstyle (M5) shares one scalp material across all options; its order is the same, and its swatch values differ per option.

| Check | Result |
|---|---|
| Reference saves (save-file index) | 0..4 = Black, Blonde, Brown, Red/Ginger, White/Grey |
| Game definition order (all 12 hairstyles) | Black, Blonde, Brown, Ginger, Grey |
| Game UI swatches (your screenshot) | black, gold, brown, orange, grey, same order |
| Catalogue (Build 2) | matches all three |

## How the game applies a colour (from asset data)

Every colour of a hairstyle uses the **same** base-colour, alpha and normal textures. Colour comes entirely from two material values:

| Material (F05) | `_Base_Color_Tint` | `_Root_Color` |
|---|---|---|
| `M_Female_05_Hair_Black` | 0.050, 0.041, 0.085 | 0, 0, 0 |
| `M_Female_05_Hair_Blonde` | 0.792, 0.748, 0.529 | 0.769, 0.722, 0.553 |
| `M_Female_05_Hair_Brown` | 0.519, 0.374, 0.154 | 0.264, 0.189, 0.074 |
| `M_Female_05_Hair_Ginger` | 0.698, 0.388, 0.102 | 0.519, 0.271, 0.100 |
| `M_Female_05_Hair_Grey` | 0.613, 0.613, 0.613 | 0.358, 0.358, 0.358 |

Each option lists the material for every renderer slot of the hairstyle prefab. For example, F05 has a separate scalp mesh plus one renderer with four slots, `[Scalp, Hair, Hair, Hair]`; F03 has three renderers, ponytail (1), bangs (2) and swept (3). The 3D preview applies exactly these materials, so a colour change shows immediately using the game's own tint values.

## Pipeline trace (Build 1 → Build 2)

| Stage | Finding | Build 2 |
|---|---|---|
| 1 Colour control | Labels from heuristic parsing; F3 showed "Option 2/4" | Labels from each option's material names (all 12 hairstyles: Black/Blonde/Brown/Ginger/Grey) |
| 2 Catalogue entry | Option order and swatches correct (verified against structured parse for all 169 items) | Unchanged |
| 3 App state | `{guid, mat}` with integer `mat` | Unchanged |
| 4 GUID / index assignment | Switching hairstyle set `mat = 0` | `carryOption`: keeps the same colour by name (Grey stays Grey), else the same index, else 0 |
| 5 Preview | SVG approximation | Real hair mesh and materials, updated immediately |
| 6 Serialisation | Correct (`"materialOption" : N`) | Unchanged; tests now also reject string indices |
| 7 Encryption | Correct | Unchanged |
| 8 Output | Byte-identical to the references | Verified again |
| 9 Reimport | Selection retained | Verified by UI test |
| Character change | Did not touch hair | Verified by UI test |

## Cross-character

The hair slot is independent of the character slot in the save. In the preview, hairstyles are skinned onto the selected investigator's own skeleton by bone name, using each hair mesh's own bind poses, which is how the game binds cosmetics. Grace's F3 hairstyle on Meg sits on Meg's head with no hand-tuned offsets.

## Verification status

- **Automated save-data verification:** the app's controls reproduce all five reference saves exactly (`tests/ui_tests.py --refs <dir>`). Node tests cover index serialisation, single-line deltas, cross-character assignments in every colour, idempotence, and reimport.
- **Not verified in-game in Build 2:** any colour other than the five reference saves, and cross-character colours. In-game testing previously confirmed cross-character hairstyles (Build 1 notes).
