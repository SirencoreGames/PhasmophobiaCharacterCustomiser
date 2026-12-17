"""Build catalogue.js from a Phasmophobia sharedassets file.

Usage (needs `pip install UnityPy`):
    python tools/extract_raw.py  <path>/sharedassets0.assets  catalogue_raw.json
    python tools/build_catalogue.py catalogue_raw.json catalogue.js

The extractor reads the raw bytes of cosmetic MonoBehaviours (IL2CPP builds ship
without type trees), so it relies on the record layout observed in the build that
was analysed. Re-run both steps after a game update and diff catalogue.js.
"""
import json, re, sys

# Slot bit -> (label, group). Bits come from the 64-bit slot mask stored after
# each cosmetic's GUID and match the low/high keys in LocalPlayerOutfit.Items.
SLOTS = {
    0: ("Character", "Character"), 33: ("Legs", "Character"), 34: ("Arms", "Character"),
    2: ("Hair", "Hair & face"), 35: ("Facial hair", "Hair & face"), 30: ("Makeup", "Hair & face"),
    25: ("Headwear", "Headwear & eyewear"), 11: ("Glasses", "Headwear & eyewear"),
    3: ("Ear 1", "Piercings"), 4: ("Ear 2", "Piercings"), 5: ("Eyebrow 1", "Piercings"),
    6: ("Eyebrow 2", "Piercings"), 7: ("Mouth", "Piercings"), 8: ("Nose 1", "Piercings"),
    9: ("Nose 2", "Piercings"), 10: ("Nose 3", "Piercings"),
    **{b: (f"Finger {b - 11}", "Rings") for b in range(12, 22)},
    22: ("Wrist 1", "Jewellery"), 23: ("Wrist 2", "Jewellery"), 24: ("Necklace", "Jewellery"),
    26: ("Outerwear", "Clothing"), 27: ("Top", "Clothing"), 28: ("Trousers", "Clothing"),
    32: ("Shoes", "Clothing"), 29: ("Charm", "Extras"), 31: ("ID card holder", "Extras"),
}
# Slots that are part of the character itself rather than purchasable cosmetics.
BASE_SLOTS = [0, 2, 33, 34, 35]
REQUIRED_SLOTS = [0, 2, 33, 34]
NICKNAMES = {"6e83f6bf-ab7a-4045-8fd2-2e6ee0f3740b": "Grace", "fd72acb7-ae70-415a-898b-af13a09d4c27": "Meg"}

def pretty(name):
    n = re.sub(r"^CD_", "", name).replace("_", " ")
    n = re.sub(r"^AW ", "Alan Wake ", n)
    n = re.sub(r"\bAw\b", "Alan Wake", n)
    n = re.sub(r"^H26 ", "Holiday '26 ", n)
    n = re.sub(r"^6ANN ", "6th Anniversary ", n)
    n = re.sub(r" (CD|Cosmetic Data)$", "", n)
    m = re.match(r"Hair ?([FM])(\d+)$", n)
    if m: n = f"Hair style {m.group(1)}{int(m.group(2))}"
    n = re.sub(r"([a-z])([A-Z])", r"\1 \2", n)
    return re.sub(r"\s+", " ", n).strip()

def opt_label(o, i, n):
    lab = o["label"]
    if n == 1: return "Default"
    if re.fullmatch(r"\d+", lab): return f"Pattern {int(lab)}"
    if len(lab) < 3 or re.fullmatch(r"[0-9a-f]{16,}", lab): return f"Option {i + 1}"
    lab = re.sub(r"([a-z])([A-Z])", r"\1 \2", lab)
    return lab.replace("Rose Gold", "Rose gold")

def material_labels(rec):
    """Label each option by the words of its own material names that differ between options."""
    if not rec or len(rec['options']) < 2: return None
    per = []
    for o in rec['options']:
        names = [m for r in o['renderers'] for m in r if m] + list(o.get('pre') or [])
        per.append(names)
    n = min(len(x) for x in per)
    for j in range(n):
        col = [x[j] for x in per]
        if len(set(col)) == len(col):
            toks = [re.split(r'[_/ ]+', re.sub(r'^.*/', '', c)) for c in col]
            common = set(toks[0]).intersection(*map(set, toks[1:]))
            labs = [' '.join(w for w in t if w not in common and w not in ('M', 'T')) for t in toks]
            if all(labs) and len(set(labs)) == len(labs):
                return [re.sub(r'([a-z])([A-Z])', r'\1 \2', l).replace('-', ' ').strip() for l in labs]
    return None

def main(src, dst, recs_path=None):
    raw = json.load(open(src))
    recs = {r['guid']: r for r in json.load(open(recs_path))} if recs_path else {}
    items = []
    for it in raw:
        if not it["slots"] or any(s not in SLOTS for s in it["slots"]): continue
        opts = it["options"]
        labels = [opt_label(o, i, len(opts)) for i, o in enumerate(opts)]
        ml = material_labels(recs.get(it["guid"]))
        if ml and len(ml) == len(labels): labels = ml
        if set(it["slots"]) & {0, 33, 34} and len(opts) == 2:
            labels = ["Standard", "Dead (in-game death look)"]
        elif set(it["slots"]) & {2, 35} and len(opts) == 5 and len(set(labels)) < 5:
            # Bald M5 options share one scalp material; order confirmed by the reference saves
            labels = ["Black", "Blonde", "Brown", "Ginger", "Grey"]
        items.append({
            "guid": it["guid"], "id": it["name"], "name": pretty(it["name"]),
            "slots": it["slots"], "icon": it.get("icon"), "locKey": it.get("locKey"),
            "options": [{"label": labels[i], "rgba": o["rgba"]} for i, o in enumerate(opts)],
        })
        if it["guid"] in NICKNAMES: items[-1]["nickname"] = NICKNAMES[it["guid"]]
        rec = recs.get(it["guid"])
        if rec and set(it["slots"]) & {25, 26, 27, 28, 32}:
            tr = rec["trailer"]; last = max([i for i, t in enumerate(tr) if isinstance(t, str)], default=-1)
            tail = [t for t in tr[last + 1:] if isinstance(t, int)]
            if tail:
                # coverage level stored after the prefab list: hats -> hat-hair variant, tops/outerwear -> visible
                # arm sections, trousers -> visible leg sections, shoes -> covered ankle (see docs/ASSET_REPORT.md)
                items[-1]["cover"] = tail[1] if 25 in it["slots"] and len(tail) > 1 else tail[-1]
    items.sort(key=lambda x: (min(x["slots"]), x["name"]))
    cat = {"version": 1, "source": "sharedassets0.assets", "slots": {str(k): {"label": v[0], "group": v[1]} for k, v in SLOTS.items()},
           "slotOrder": list(SLOTS.keys()),
           "baseSlots": BASE_SLOTS, "requiredSlots": REQUIRED_SLOTS, "items": items}
    with open(dst, "w", encoding="utf-8") as f:
        f.write("// Generated by tools/build_catalogue.py — cosmetic definitions only, no save data.\n")
        f.write("window.PHASMO_CATALOGUE = " + json.dumps(cat, indent=1) + ";\n")
    print(len(items), "items written to", dst)

if __name__ == "__main__":
    main(*sys.argv[1:4])
