#!/usr/bin/env python3
"""TechForge v35 - lazy tab test (real Chromium).
Usage: python tools/test_lazy_tabs.py dist/TechForge_v35_Full_Product_Specifications.html
Loads the app twice: eager (localStorage techforge-eager=1, how v34.1 behaved) and lazy (default). Checks that the
Laptops, Peripherals and IoT tabs are drawn on first visit, that they then contain exactly what the eager build
draws, that the first screen holds far fewer page elements, and that nothing throws."""
import json, pathlib, sys
from playwright.sync_api import sync_playwright
f = pathlib.Path(sys.argv[1]).resolve()
TABS = ['laptop', 'peripherals', 'iot']
STATS = "(t) => { const v = document.getElementById('view-' + t); return { elements: v.querySelectorAll('*').length, text: v.innerText.length, actions: v.querySelectorAll('[data-tf-on-click]').length } }"
def run(eager):
    with sync_playwright() as p:
        b = p.chromium.launch(args=['--no-sandbox']); ctx = b.new_context(viewport={'width': 1440, 'height': 900})
        ctx.route('**/*', lambda r: r.continue_() if r.request.url.startswith(('file:', 'data:', 'blob:')) else r.abort())
        if eager: ctx.add_init_script("localStorage.setItem('techforge-eager','1')")
        pg = ctx.new_page(); errs = []; pg.on('pageerror', lambda e: errs.append(str(e)[:150]))
        pg.goto(f.as_uri()); pg.wait_for_timeout(2500)
        dom_at_load = pg.evaluate('() => document.querySelectorAll("*").length')
        before = {t: pg.evaluate(STATS, t) for t in TABS}
        state = pg.evaluate('() => window.tfLazyTabsState ? window.tfLazyTabsState() : null')
        after = {}
        for t in TABS:
            pg.evaluate(f"switchTab('{t}')"); pg.wait_for_timeout(700); after[t] = pg.evaluate(STATS, t)
        state2 = pg.evaluate('() => window.tfLazyTabsState ? window.tfLazyTabsState() : null'); title = pg.title(); b.close()
    return {'state2': state2, 'dom_at_load': dom_at_load, 'before': before, 'state': state, 'after': after, 'errors': errs, 'title': title}
e, l = run(True), run(False)
res = {}
res['1 eager build draws all three tabs at startup (how v34.1 behaved)'] = all(e['before'][t]['elements'] > 200 for t in TABS)
res['2 lazy build leaves the three tabs unrendered at startup'] = all(l['before'][t]['elements'] < 220 for t in TABS) and l['state'] and any(l['state']['skipped'].values()) and not any(l['state']['flushed'].values())
res['3 lazy build starts with far fewer page elements'] = l['dom_at_load'] < e['dom_at_load'] * 0.8
res['4 after the first visit every tab holds exactly what the eager build draws'] = all(l['after'][t] == e['after'][t] for t in TABS)
res['5 the guard reports every tab as drawn after the visits'] = bool(l['state2']) and all(l['state2']['flushed'].get(t) for t in TABS)
res['6 no page errors in either build'] = not e['errors'] and not l['errors']
res['7 tab title still changes on navigation'] = l['title'] == 'TechForge \u00b7 IoT Lab'
for k, v in res.items(): print(('PASS  ' if v else 'FAIL  ') + k)
print('\nelements on the first screen: eager', e['dom_at_load'], '| lazy', l['dom_at_load'])
print('eager after:', e['after']); print('lazy  after:', l['after'])
ok = all(res.values()); print('\nPASS' if ok else '\nFAIL'); sys.exit(0 if ok else 1)
