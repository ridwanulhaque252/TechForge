#!/usr/bin/env python3
"""TechForge v35 - startup profiler. Usage: python tools/profile.py dist/TechForge_v35_Full_Product_Specifications.html
Records a Chrome CPU profile while the page loads and prints the functions that burn the most time,
grouped by the inline <script id=...> block they live in. Use it to find what makes startup slow."""
import collections, pathlib, re, sys
from playwright.sync_api import sync_playwright
f = pathlib.Path(sys.argv[1]).resolve(); text = f.read_text(encoding='utf-8')
starts = [(text[:m.start()].count('\n'), (re.search(r'id="([^"]+)"', m.group(0)) or [0, 'anonymous'])[1]) for m in re.finditer(r'<script[^>]*>', text)]
def block(line):
    b = '?'
    for l, i in starts:
        if l <= line: b = i
        else: break
    return b
with sync_playwright() as p:
    br = p.chromium.launch(args=['--no-sandbox']); ctx = br.new_context()
    ctx.route('**/*', lambda r: r.continue_() if r.request.url.startswith(('file:', 'data:', 'blob:')) else r.abort())
    pg = ctx.new_page(); c = ctx.new_cdp_session(pg)
    c.send('Profiler.enable'); c.send('Profiler.setSamplingInterval', {'interval': 500}); c.send('Profiler.start')
    pg.goto(f.as_uri()); pg.wait_for_timeout(3000); prof = c.send('Profiler.stop')['profile']; br.close()
nodes = {n['id']: n for n in prof['nodes']}; selft = collections.Counter(); byblock = collections.Counter()
for sid, dt in zip(prof['samples'], prof['timeDeltas']):
    cf = nodes[sid]['callFrame']
    if cf['functionName'] in ('(idle)', '(program)', '(garbage collector)'): continue
    selft[(cf['functionName'] or '(anonymous)', block(cf['lineNumber']))] += dt; byblock[block(cf['lineNumber'])] += dt
# inclusive time: how long each named function was on the stack (it includes the functions it called)
parent = {}
for n in prof['nodes']:
    for c in n.get('children', []): parent[c] = n['id']
incl = collections.Counter()
for sid, dt in zip(prof['samples'], prof['timeDeltas']):
    seen, nid = set(), sid
    while nid is not None:
        cf = nodes[nid]['callFrame']; name = cf['functionName'] or ''
        if name and name not in ('(root)', '(program)', '(idle)', '(garbage collector)') and name not in seen:
            seen.add(name); incl[(name, block(cf['lineNumber']))] += dt
        nid = parent.get(nid)
print('inclusive time, named functions (ms):')
for (fn, b), t in incl.most_common(14): print(f'  {round(t / 1000):5d}  {fn}  [{b}]')
print('busy time by script block (ms):', [(k, round(v / 1000)) for k, v in byblock.most_common(6)])
print('hottest functions (self ms):')
for (fn, b), t in selft.most_common(12): print(f'  {round(t / 1000):5d}  {fn}  [{b}]')
