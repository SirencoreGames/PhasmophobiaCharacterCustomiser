"""Phasmophobia Character Customiser - preview pack extractor.

Reads your installed Phasmophobia files (read-only) and writes ../../pack next to the app:
3D models, textures and cosmetic icons for the in-app preview. Nothing in the game folder
is modified and nothing is sent anywhere. Extracted game assets stay on your computer;
do not redistribute the generated pack.

Usage: double-click ../extract_assets.bat, or  python extract_assets.py [path\\to\\Phasmophobia_Data]
"""
import json, os, re, sys, time, traceback
HERE = os.path.dirname(os.path.abspath(__file__))
APP = os.path.abspath(os.path.join(HERE, '..', '..'))
OUT = os.path.join(APP, 'pack')

def log(*a):
    print(time.strftime('%H:%M:%S'), *a, flush=True)

def steam_libraries():
    roots = [os.path.expandvars(r'%ProgramFiles(x86)%\Steam'), os.path.expandvars(r'%ProgramFiles%\Steam')]
    try:
        import winreg
        for hive, key in ((winreg.HKEY_CURRENT_USER, r'Software\Valve\Steam'), (winreg.HKEY_LOCAL_MACHINE, r'SOFTWARE\WOW6432Node\Valve\Steam')):
            try:
                with winreg.OpenKey(hive, key) as k:
                    for v in ('SteamPath', 'InstallPath'):
                        try: roots.append(winreg.QueryValueEx(k, v)[0])
                        except OSError: pass
            except OSError: pass
    except ImportError: pass
    libs = []
    for r in roots:
        vdf = os.path.join(r, 'steamapps', 'libraryfolders.vdf')
        if os.path.exists(vdf):
            libs += [p.replace('\\\\', '\\') for p in re.findall(r'"path"\s+"([^"]+)"', open(vdf, encoding='utf-8', errors='ignore').read())]
        libs.append(r)
    return list(dict.fromkeys(libs))

def find_data():
    if len(sys.argv) > 1: return sys.argv[1]
    for lib in steam_libraries():
        d = os.path.join(lib, 'steamapps', 'common', 'Phasmophobia', 'Phasmophobia_Data')
        if os.path.exists(os.path.join(d, 'resources.assets')): return d
    raise SystemExit('Phasmophobia_Data not found. Run: python extract_assets.py "X:\\...\\Phasmophobia\\Phasmophobia_Data"')

def catalogue():
    t = open(os.path.join(APP, 'catalogue.js'), encoding='utf-8').read()
    items = json.loads(t[t.index('=') + 1:].rstrip().rstrip(';'))['items']
    return {i['guid'] for i in items}, {i['guid']: i['icon'] for i in items if i.get('icon')}

if __name__ == '__main__':
    sys.path.insert(0, HERE)
    from export_pack import Exporter
    data = find_data(); log('game data:', data); log('output:', OUT)
    try:
        guids, icons = catalogue()
        Exporter(data, OUT, log).run(guids, icons)
        log('Done. Reload index.html to see the 3D preview.')
    except Exception:
        traceback.print_exc(); log('FAILED - see the messages above'); sys.exit(1)
