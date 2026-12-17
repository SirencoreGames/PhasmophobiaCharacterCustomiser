# Build 2 changelog

## Preview

- **Removed** the procedural SVG figure.
- **New** real-time 3D preview (`viewer.js`, bundled Three.js r170) built from your own game files:
  - each investigator's actual head, face, eyes, arms and legs on their own skeleton
  - authentic hairstyles, clothing, shoes, hats, glasses, piercings, rings, necklace, ID card holder and charms
  - drag to rotate, scroll to zoom, Full body / Portrait buttons, neutral lighting and pose
  - updates immediately when anything changes; loads only the parts in use
  - body sections hidden under clothing using the coverage levels stored in the game's definitions, and the reduced "Outer" top meshes used under jackets
- **Cross-character combinations** are assembled by bone name from each mesh's own bind poses: no invented offsets and no restrictions.
- **No preview pack, no fake preview:** the app says how to create the pack and keeps full save-editing functionality.

## Hair colour

- **Investigated** with your five in-game reference saves (see `HAIR_COLOUR_REPORT.md`). Only `materialOption` changes: 0 Black … 4 Grey.
- **Fixed:** Grace's hairstyle (F3) showed "Option 2 / Option 4" instead of Blonde / Ginger. All option labels are now taken from each option's own material names, which improved labels across 60+ cosmetics.
- **Fixed:** switching hairstyle reset the colour to Black. The colour is now kept by name (or by index when the name doesn't exist).
- **Verified:** the app's controls reproduce every reference save byte-for-byte after decryption.

## Thumbnails and interface

- **Authentic icons** from the game for characters, hairstyles, clothing, hats, glasses, piercings, jewellery, charms and the ID card holder. Props without an icon get a thumbnail rendered from their model.
- **Larger preview** layout. Cards show the icon, "Equipped", and "Owned" / "Base" / "Worn" / "🔒 Not owned".
- **Swatches** use the game's own swatch colours; colourless option swatches are hidden.

## Asset pipeline

- `tools/extract_assets.bat`: one-time, read-only extraction from your installed Phasmophobia (finds it through Steam), writing `pack/`. It sets up a private Python 3.12 automatically.
- `tools/extractor/catparse.py`: structured decoder for the game's cosmetic definitions (options, per-renderer materials, prefab variants, coverage levels).
- `tools/build_catalogue.py`: adds material-derived labels and coverage levels.

## Tests

- **Node:** 17 tests, including hair-colour order for all 12 hairstyles, single-line colour deltas, cross-character hair in every colour, integer serialisation, and idempotence.
- **UI (`tests/ui_tests.py`):** 12 tests covering the real controls: colour, hairstyle switch keeps colour, character switch keeps hair, reimport, missing pack, and optional private reference-save replay (`--refs`).

## Unchanged

Save safety is unchanged: local-only processing, encryption round-trip checks, automatic backups, the integrity checks, unknown slot and GUID preservation, ownership locks, presets, and no changes to money, progression, statistics or ownership.
