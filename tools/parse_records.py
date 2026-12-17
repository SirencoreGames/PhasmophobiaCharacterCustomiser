"""Decode the game's cosmetic definition records into records.json (used by build_catalogue.py).
Usage: python tools/parse_records.py "<Phasmophobia_Data>/sharedassets0.assets" records.json"""
import json, os, sys
sys.path.insert(0, os.path.join(os.path.dirname(os.path.abspath(__file__)), 'extractor'))
import UnityPy
from catparse import parse_record, structure
env = UnityPy.load(sys.argv[1]); out = []
for o in env.objects:
    if o.type.name != 'MonoBehaviour': continue
    r = parse_record(o.get_raw_data())
    if r and all(s <= 35 for s in r['slots']) and 1 not in r['slots']:
        r['struct'] = structure(r); out.append(r)
json.dump(out, open(sys.argv[2], 'w'), indent=0); print(len(out), 'records')
