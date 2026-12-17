"""UI regression tests: drive the real page in headless Chromium (pip install playwright; playwright install chromium).

  python tests/ui_tests.py                 # synthetic fixture only
  python tests/ui_tests.py --refs DIR      # also replay private in-game reference saves:
                                           # DIR/Black.txt Blonde.txt Brown.txt Red.txt White.txt (same character + hairstyle,
                                           # one per hair colour). They are read locally and never copied anywhere.

Verifies via the app's own controls that each colour produces exactly the reference appearance data.
Automated save-data verification only: it does not prove how the game renders a combination.
"""
import asyncio, os, subprocess, sys, json, tempfile
from playwright.async_api import async_playwright

HERE = os.path.dirname(os.path.abspath(__file__)); APP = 'file://' + os.path.join(HERE, '..', 'index.html')
FIX = os.path.join(HERE, 'fixtures', 'synthetic_save.encrypted.txt')
COLOUR_FILES = {'Black': 'Black', 'Blonde': 'Blonde', 'Brown': 'Brown', 'Ginger': 'Red', 'Grey': 'White'}
GRACE_HAIR = 'f26b27cf-b356-4736-8a3a-1a93ccd5fc01'
results = []

def ok(name, cond, detail=''):
    results.append((name, bool(cond))); print(('  ok   ' if cond else '  FAIL ') + name + ('' if cond else ' — ' + str(detail)))

def node_eval(js):
    return subprocess.run(['node', '-e', js], capture_output=True, text=True, cwd=os.path.join(HERE, '..')).stdout.strip()

def slots_of(path):
    return json.loads(node_eval(f"""const E=require('./es3.js'),fs=require('fs');(async()=>{{const s=await E.load(new Uint8Array(fs.readFileSync({json.dumps(path)})));
      console.log(JSON.stringify(Object.fromEntries(E.slotsFromInfo(s.info))))}})()"""))

def same_text(a, b):
    return node_eval(f"""const E=require('./es3.js'),fs=require('fs');(async()=>{{const x=await E.load(new Uint8Array(fs.readFileSync({json.dumps(a)})));
      const y=await E.load(new Uint8Array(fs.readFileSync({json.dumps(b)})));console.log(x.text===y.text)}})()""") == 'true'

async def open_page(b, save):
    pg = await b.new_page(accept_downloads=True, viewport={'width': 1400, 'height': 950})
    errs = []; pg.on('pageerror', lambda e: errs.append(str(e)))
    await pg.goto(APP); await pg.set_input_files('#fileinput', save); await pg.wait_for_selector('#editor.on')
    return pg, errs

async def export(pg, path):
    async with pg.expect_download() as d0: await pg.click('#download')
    async with pg.expect_download() as d1: pass
    await (await d1.value).save_as(path)

async def main(refs):
    tmp = tempfile.mkdtemp()
    async with async_playwright() as p:
        b = await p.chromium.launch(args=['--allow-file-access-from-files'])
        # 1 colour labels and selection
        pg, errs = await open_page(b, FIX)
        await pg.click('#tabs button:has-text("Hair")')
        labels = await pg.locator('.opt').all_inner_texts()
        ok('hair colour controls are labelled Black/Blonde/Brown/Ginger/Grey', [l.strip() for l in labels] == list(COLOUR_FILES), labels)
        await pg.click('.opt:has-text("Grey")'); await export(pg, os.path.join(tmp, 'a.txt'))
        s = slots_of(os.path.join(tmp, 'a.txt')); ok('choosing Grey writes materialOption 4 to the hair slot', s['2']['mat'] == 4, s['2'])
        # 2 switching hairstyle keeps the colour
        await pg.click('.item:has-text("Hair style F3")'); await export(pg, os.path.join(tmp, 'b.txt'))
        s = slots_of(os.path.join(tmp, 'b.txt'))
        ok('switching hairstyle keeps the selected colour (Grey stays Grey)', s['2'] == {'guid': GRACE_HAIR, 'mat': 4}, s['2'])
        # 3 changing character does not touch hair
        await pg.click('#tabs button:has-text("Character")'); await pg.click('.item.char >> nth=2')
        await export(pg, os.path.join(tmp, 'c.txt')); s2 = slots_of(os.path.join(tmp, 'c.txt'))
        ok('changing base character leaves hairstyle and colour unchanged', s2['2'] == {'guid': GRACE_HAIR, 'mat': 4}, s2['2'])
        # 4 reimport retains exact combination
        await pg.close(); pg, errs2 = await open_page(b, os.path.join(tmp, 'c.txt'))
        await pg.click('#tabs button:has-text("Hair")')
        on = await pg.locator('.opt.on').inner_text(); eq = await pg.locator('.item.on .nm').inner_text()
        ok('reimported save shows the same hairstyle and colour selected', on.strip() == 'Grey' and 'F3' in eq, (on, eq))
        ok('no page errors', not errs and not errs2, errs + errs2)
        await pg.close()
        # 5 missing preview pack is reported, not faked
        pg, errs = await open_page(b, FIX)
        has_pack = await pg.evaluate('!!window.PCC_MANIFEST')
        msg = await pg.inner_text('#stage')
        ok('without a preview pack the app says so (no placeholder figure)', has_pack or 'not found' in msg, msg[:80])
        await pg.close()
        # 6 reference saves (private, optional)
        if refs:
            for label, fn in COLOUR_FILES.items():
                pg, errs = await open_page(b, os.path.join(refs, 'Black.txt'))
                await pg.click('#tabs button:has-text("Hair")'); await pg.click(f'.opt:has-text("{label}")')
                out = os.path.join(tmp, f'ref_{fn}.txt'); await export(pg, out)
                ok(f'reference: app controls reproduce SaveFile{fn} exactly', same_text(out, os.path.join(refs, fn + '.txt')))
                await pg.close()
        await b.close()
    n = sum(1 for _, c in results if not c); print(f'\n{len(results) - n} passed, {n} failed'); sys.exit(1 if n else 0)

if __name__ == '__main__':
    refs = sys.argv[sys.argv.index('--refs') + 1] if '--refs' in sys.argv else None
    asyncio.run(main(refs))
