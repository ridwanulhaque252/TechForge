#!/usr/bin/env python3
"""TechForge v34.1 - benchmark data fallback test (real Chromium, simulated outages).
Usage: python tools/test_bench_fallback.py dist/TechForge_v34.1_Full_Product_Specifications.html
Checks the chain live -> copy saved in the browser -> copy bundled in the release, and that poisoned or
mislicensed data is rejected (never displayed, never saved over the good copy)."""
import json, pathlib, re, sys
from playwright.sync_api import sync_playwright
f = pathlib.Path(sys.argv[1]).resolve()
data = json.loads(pathlib.Path('data/opengpubenchmarks.dashboard.json').read_text(encoding='utf-8'))
poison = json.loads(json.dumps(data)); poison['metadata']['synthetic_data'] = True; poison['records'] = poison['records'][:5]
nolic = json.loads(json.dumps(data)); nolic['_license'] = {'name': 'CC-BY-NC-4.0', 'url': 'https://example.com'}; nolic['metadata']['license'] = {'id': 'CC-BY-NC-4.0'}; nolic['records'] = nolic['records'][:7]
mode = {'m': 'down'}
CORS = {'access-control-allow-origin': '*', 'content-type': 'application/json'}
def route(r):
    u = r.request.url
    if u.startswith(('file:', 'data:', 'blob:')): return r.continue_()
    if 'opengpubenchmarks.com' in u:
        body = {'live': data, 'synthetic': poison, 'licence': nolic}.get(mode['m'])
        return r.fulfill(status=200, headers=CORS, body=json.dumps(body)) if body else r.abort()
    r.abort()
def status(pg):
    pg.evaluate('(f) => window.refreshBenchmarkSourceStatus(f)', True); pg.wait_for_timeout(500)
    t = pg.evaluate("document.getElementById('tf-benchmark-source-status').textContent")
    n = re.search(r'loaded: (\d+) non-synthetic', t)
    return t, int(n.group(1)) if n else None
res = {}
with sync_playwright() as p:
    b = p.chromium.launch(args=['--no-sandbox'])
    def new_page(**kw):
        ctx = b.new_context(viewport={'width': 1440, 'height': 900}); ctx.route('**/*', route)
        pg = ctx.new_page(); errs = []; pg.on('pageerror', lambda e: errs.append(str(e)[:150]))
        pg.goto(f.as_uri()); pg.wait_for_timeout(1200); pg.evaluate("openBenchmarkPlanner('pc')"); pg.wait_for_timeout(300)
        return pg, errs
    pg, errs = new_page()
    mode['m'] = 'down'; t, n = status(pg);   res['1 live down, nothing saved yet -> bundled copy'] = 'Live source unreachable' in t and 'bundled with this TechForge release' in t and ' old;' in t and n == 210
    mode['m'] = 'live'; t, n = status(pg);   res['2 live works -> no warning, 210 game records'] = 'Live source unreachable' not in t and n == 210
    pg.wait_for_timeout(500)
    mode['m'] = 'down'; t, n = status(pg);   res['3 live down again -> copy saved in this browser'] = 'saved in this browser' in t and n == 210
    pg.reload(); pg.wait_for_timeout(1200); pg.evaluate("openBenchmarkPlanner('pc')"); pg.wait_for_timeout(300)
    t, n = status(pg);                       res['4 after a full page reload the saved copy survives'] = 'saved in this browser' in t and n == 210
    mode['m'] = 'synthetic'; t, n = status(pg); res['5 poisoned (synthetic) data rejected, good copy kept'] = 'synthetic' in t and n == 210
    mode['m'] = 'licence'; t, n = status(pg);   res['6 wrong licence rejected, good copy kept'] = 'CC BY 4.0' in t and n == 210
    mode['m'] = 'down'; t, n = status(pg);   res['7 poisoned data never overwrote the saved copy'] = 'saved in this browser' in t and n == 210
    res['(page errors in session A)'] = errs == []
    pg2, errs2 = new_page(); pg2.evaluate("document.getElementById('tf-bench-snapshot').remove()")
    mode['m'] = 'down'; t, n = status(pg2); res['8 no live, no saved, no bundled -> honest "unavailable", no invented FPS'] = t.startswith('Public game data is unavailable') and 'no unverified FPS' in t and n is None
    pg3, errs3 = new_page(); pg3.evaluate("document.getElementById('tf-bench-snapshot').textContent='not-a-valid-snapshot'")
    t, n = status(pg3);                       res['9 corrupted bundled copy is ignored safely'] = t.startswith('Public game data is unavailable')
    res['(page errors in sessions B and C)'] = errs2 == [] and errs3 == []
    b.close()
ok = all(res.values())
for k, v in res.items(): print(('PASS  ' if v else 'FAIL  ') + k)
print('\nPASS' if ok else '\nFAIL'); sys.exit(0 if ok else 1)
