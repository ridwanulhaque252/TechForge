#!/usr/bin/env python3
"""TechForge v35 - benchmark history test (real Chromium).
Usage: python tools/test_bench_history.py dist/TechForge_v35_Full_Product_Specifications.html
Runs real simulations and checks that each is saved, that clearing the build and reloading the page keep them,
that a saved result can be viewed read-only, deleted and cleared, and that poisoned saved data cannot run code."""
import json, pathlib, sys
from playwright.sync_api import sync_playwright
f = pathlib.Path(sys.argv[1]).resolve()
res = {}
POISON = """() => new Promise((res, rej) => { const q = indexedDB.open('techforge-cache', 1); q.onsuccess = () => { const db = q.result; const tx = db.transaction('kv', 'readwrite'); const st = tx.objectStore('kv'); const g = st.get('bench-history-v1');
  g.onsuccess = () => { const a = g.result || []; a.unshift({ id: 'evil1', ts: new Date().toISOString(), mode: 'pc', hw: '<img src=x onerror=window.__xss=1>', targets: ['<b>x</b>'], baseline: false,
    html: '<img src=x onerror="window.__xss=2"><svg onload="window.__xss=3"></svg><a href="javascript:window.__xss=4">x</a><script>window.__xss=5<\\/script><button data-tf-on-click="alert(1)">b</button><p>kept text</p>' }); st.put(a, 'bench-history-v1'); };
  tx.oncomplete = () => res(true); tx.onerror = () => rej(tx.error); }; q.onerror = () => rej(q.error); })"""
with sync_playwright() as p:
    b = p.chromium.launch(args=['--no-sandbox']); ctx = b.new_context(viewport={'width': 1440, 'height': 900})
    ctx.route('**/*', lambda r: r.continue_() if r.request.url.startswith(('file:', 'data:', 'blob:')) else r.abort())
    pg = ctx.new_page(); errs = []; pg.on('pageerror', lambda e: errs.append(str(e)[:150])); pg.on('dialog', lambda d: d.accept())
    def load(): pg.goto(f.as_uri()); pg.wait_for_timeout(2200)
    def state(): return pg.evaluate('() => window.tfBenchHistoryState()')
    def box(mode='pc'): return pg.evaluate('(m) => { const d = document.querySelector(\'[data-tf-bench-history="\' + m + \'"]\'); return d ? d.textContent : null }', mode)
    def run_sim(mode='pc'):
        pg.evaluate(f"openBenchmarkPlanner('{mode}')"); pg.wait_for_timeout(250); pg.evaluate('runSelectedBenchmarkSimulation()'); pg.wait_for_timeout(2400)
    load()
    res['1 empty history shows a clear empty state'] = 'No saved results yet' in (box() or '')
    run_sim(); s1 = state()
    res['2 a finished simulation is saved automatically'] = s1['count'] == 1
    res['3 the history lists the hardware it was run on'] = 'RTX 5090' in (box() or '') and 'saved' in (box() or '')
    pg.evaluate('resetBuild()'); pg.wait_for_timeout(400)
    res['4 clearing the build does not touch the history'] = state()['count'] == 1
    load()
    res['5 the history survives a full page reload'] = state()['count'] == 1 and 'RTX 5090' in (box() or '')
    live_ids = pg.evaluate('() => document.querySelectorAll("[id=bench-fps-val]").length')
    pg.evaluate(f"tfBenchHistoryView('pc', '{s1['ids'][0]}')"); pg.wait_for_timeout(400)
    v = pg.evaluate('() => { const e = document.querySelector("[data-tf-bench-view]"); return { hidden: e.classList.contains("hidden"), text: e.innerText.length, banner: e.innerText.includes("Not recalculated"), ids: document.querySelectorAll("[id=bench-fps-val]").length, buttons: e.querySelectorAll("button").length } }')
    res['6 a saved result opens read-only with the full report and a "not recalculated" notice'] = (not v['hidden']) and v['text'] > 3000 and v['banner']
    res['7 the saved copy adds no duplicate element ids and no action buttons'] = v['ids'] == live_ids and v['buttons'] == 1
    run_sim(); s2 = state()
    res['8 a second run is saved, newest first'] = s2['count'] == 2 and s2['ids'][0] > s2['ids'][1]
    pg.evaluate(f"tfBenchHistoryDelete('pc', '{s2['ids'][1]}')"); pg.wait_for_timeout(300)
    res['9 one saved result can be deleted'] = state()['count'] == 1
    run_sim('studio'); s3 = state()
    res['10 lab / workstation runs are saved too'] = s3['count'] == 2 and 'saved' in (box('studio') or '')
    pg.evaluate("tfBenchHistoryClear('pc')"); pg.wait_for_timeout(300); load()
    res['11 Clear history (PC) empties only the PC list and persists'] = 'No saved results yet' in (box('pc') or '') and state()['count'] == 1
    pg.evaluate(POISON); load(); pg.evaluate("window.__xss = 0")
    pg.evaluate("tfBenchHistoryView('pc', 'evil1')"); pg.wait_for_timeout(600)
    z = pg.evaluate("""() => { const d = document.querySelector("[data-tf-bench-history=pc]"), e = d.querySelector("[data-tf-bench-view]"), saved = e.querySelector("div.space-y-6");
      const attrs = [...saved.querySelectorAll("*")].flatMap(n => [...n.attributes].map(a => a.name));
      return { xss: window.__xss, savedHtml: saved.innerHTML, badAttrs: attrs.filter(a => /^(on|data-tf-on-)/i.test(a)), buttons: saved.querySelectorAll("button").length,
        rowImgs: [...d.querySelectorAll("div.p-3")].filter(r => r.querySelector("img")).length, kept: saved.innerText.includes("kept text"), rowText: d.textContent.includes("<img src=x") } }""")
    res['12 poisoned saved data cannot run code or inject actions (stored-XSS test)'] = (z['xss'] == 0 and z['badAttrs'] == [] and z['buttons'] == 0 and 'javascript:' not in z['savedHtml'] and '<script' not in z['savedHtml'] and z['rowImgs'] == 0 and z['kept'])
    res['13 poisoned text is shown as harmless text, not markup'] = z['rowText']
    if not res['12 poisoned saved data cannot run code or inject actions (stored-XSS test)']: print('DEBUG z =', json.dumps({k: (v[:300] if isinstance(v, str) else v) for k, v in z.items()}))
    res['(no page errors)'] = errs == []
    b.close()
for k, v in res.items(): print(('PASS  ' if v else 'FAIL  ') + k)
ok = all(res.values()); print('\nPASS' if ok else '\nFAIL'); sys.exit(0 if ok else 1)
