#!/usr/bin/env python3
"""TechForge v34.1 - QA runner (real Chromium via Playwright).
Usage: python tools/qa.py dist/TechForge_v34.1_Full_Product_Specifications.html [outdir]
Checks: load errors, CSP violations, page titles, missing Tailwind classes, horizontal overflow on
phone/tablet/desktop in dark+light, click-through smoke test, XSS probes, basic load timings."""
import json, pathlib, re, sys, time
from playwright.sync_api import sync_playwright

VERSION = 'v34.1'
html = pathlib.Path(sys.argv[1]).resolve()
out = pathlib.Path(sys.argv[2] if len(sys.argv) > 2 else 'qa-out'); out.mkdir(exist_ok=True)
FA = pathlib.Path('node_modules/@fortawesome/fontawesome-free')
TABS = {'desktop': 'Desktop PC Builder', 'laptop': 'Laptops', 'peripherals': 'Peripherals', 'iot': 'IoT Lab',
        'studio': 'Lab & Workstation Studio', 'stores': 'Store Finder', 'notes': 'Notes', 'mybuilds': 'My Builds'}
VIEWPORTS = {'phone': (390, 844), 'tablet': (820, 1180), 'desktop': (1440, 900)}
TW = re.compile(r'^(?:[a-z-]+:)*-?(?:p|m|px|py|pt|pb|pl|pr|mx|my|mt|mb|ml|mr|w|h|min-w|max-w|min-h|max-h|gap|space-x|space-y|text|bg|border|rounded|flex|grid|col|row|font|leading|tracking|shadow|ring|opacity|z|top|left|right|bottom|inset|overflow|items|justify|self|order|translate|scale|rotate|transition|duration|ease|cursor|select|pointer|object|aspect|divide|from|via|to|fill|stroke|whitespace|break|truncate|line-clamp|sr|hidden|block|inline|absolute|relative|fixed|sticky|uppercase|underline|italic)(?:-|$)')
R = {'version': VERSION, 'file': html.name}
external, consolemsgs, pageerrors, dialogs, localfail = set(), [], [], [], []

def route(r):
    u = r.request.url
    if u.startswith(('file://', 'data:', 'blob:')): return r.continue_()
    if 'font-awesome/6.4.0/' in u and FA.exists():
        p = FA / u.split('font-awesome/6.4.0/')[1].split('?')[0]
        if p.exists(): return r.fulfill(path=str(p), headers={'access-control-allow-origin': '*'})
    external.add(u.split('?')[0][:90]); r.abort()

JS_TOKENS = """() => { const sel = []; for (const ss of document.styleSheets) { let rs; try { rs = ss.cssRules } catch (e) { continue }
  const walk = a => { for (const r of a) { if (r.selectorText) sel.push(r.selectorText); if (r.cssRules) walk(r.cssRules) } }; walk(rs) }
  const all = sel.join(' '), t = new Set(); document.querySelectorAll('[class]').forEach(e => (e.getAttribute('class') || '').split(/\\s+/).forEach(x => x && t.add(x)));
  return [...t].filter(x => !all.includes('.' + CSS.escape(x))) }"""
JS_OVERFLOW = """() => { const w = document.documentElement.clientWidth, o = document.documentElement.scrollWidth - w; if (o <= 1) return [0, []];
  const bad = []; document.querySelectorAll('body *').forEach(e => { const r = e.getBoundingClientRect(); if (r.width && r.right > w + 1 && getComputedStyle(e).position !== 'fixed' && bad.length < 3) bad.push(e.tagName.toLowerCase() + (e.id ? '#' + e.id : '') + ' +' + Math.round(r.right - w) + 'px') });
  return [o, bad] }"""
JS_XSS = """() => { window.__xss = 0; const d = document.createElement('div'); document.body.appendChild(d);
  d.innerHTML = '<img src=x onerror="window.__xss=1"><svg onload="window.__xss=2"></svg><a href="javascript:window.__xss=3">x</a><script>window.__xss=4<\\/script><iframe src="javascript:1"></iframe><button id="xb" data-tf-on-click="alert(1)">b</button><a href="java&#9;script:window.__xss=6">y</a><a href="java\\tscript:window.__xss=7">z</a><svg/onload=window.__xss=8></svg><details open ontoggle=window.__xss=9><input autofocus onfocus=window.__xss=10><math><mi xlink:href="data:x,<script>window.__xss=11</script>"></mi></math>';
  d.insertAdjacentHTML('beforeend', '<img src=x onerror="window.__xss=5">');
  const h = d.innerHTML; let ev = false, fn = false; try { eval('1') } catch (e) { ev = true } try { new Function('1') } catch (e) { fn = true }
  return { sanitised: !/onerror|onload|ontoggle|onfocus|javascript:|<script|<iframe|xlink:href/i.test(h), evalBlocked: ev, functionBlocked: fn, html: h.slice(0, 160) } }"""

with sync_playwright() as p:
    b = p.chromium.launch(args=['--no-sandbox'])
    ctx = b.new_context(viewport={'width': 1440, 'height': 900})
    ctx.route('**/*', route)
    page = ctx.new_page(); ctx.on('page', lambda pg: pg.close() if pg != page else None)
    page.add_init_script("window.__csp=[];window.__tfRemoved=[];window.__lt=0;document.addEventListener('securitypolicyviolation',e=>window.__csp.push(e.violatedDirective+' | '+(e.blockedURI||'').slice(0,40)+' | '+(e.sample||'').slice(0,50)+' | '+((e.target&&e.target.outerHTML)||'').slice(0,140)));try{new PerformanceObserver(l=>l.getEntries().forEach(e=>window.__lt+=Math.max(0,e.duration-50))).observe({type:'longtask',buffered:true})}catch(e){}")
    page.on('console', lambda m: consolemsgs.append((m.type, m.text[:160])) if m.type in ('error', 'warning') else None)
    page.on('pageerror', lambda e: pageerrors.append(str(e)[:200]))
    page.on('requestfailed', lambda r: localfail.append(r.url[:120] + ' ' + str(r.failure)) if r.url.startswith(('file:', 'data:')) else None)
    page.on('dialog', lambda d: (dialogs.append(d.message), d.dismiss()))
    t0 = time.time(); page.goto(html.as_uri()); page.wait_for_load_state('load'); page.wait_for_timeout(1500)
    nav = page.evaluate("()=>{const n=performance.getEntriesByType('navigation')[0],f=performance.getEntriesByType('paint').find(x=>x.name==='first-contentful-paint');return{domContentLoadedMs:Math.round(n.domContentLoadedEventEnd),loadMs:Math.round(n.loadEventEnd),fcpMs:f?Math.round(f.startTime):null,longTaskBlockingMs:Math.round(window.__lt)}}")
    R['timings_cold_load'] = nav; R['initial_title'] = page.title()
    meta = page.evaluate("()=>document.querySelector('meta[http-equiv=\"Content-Security-Policy\"]').content")
    sp = re.search(r'script-src([^;]*)', meta).group(1)
    R['csp_script_src_unsafe'] = bool(re.search(r"'unsafe-(inline|eval)'", sp)); R['csp_script_src_hashes'] = sp.count('sha256-')
    titles, missing, overflow, shots = {}, set(), {}, []
    for theme in ('dark', 'light'):
        page.evaluate("t=>{document.documentElement.classList.toggle('dark',t==='dark');localStorage.setItem('techforge-theme',t)}", theme)
        for vp, (w, h) in VIEWPORTS.items():
            page.set_viewport_size({'width': w, 'height': h})
            for tab, name in TABS.items():
                page.evaluate(f"switchTab('{tab}')"); page.wait_for_timeout(250)
                if theme == 'dark' and vp == 'desktop': titles[tab] = page.title()
                for t in page.evaluate(JS_TOKENS):
                    if TW.match(t): missing.add(t)
                o, bad = page.evaluate(JS_OVERFLOW)
                if o: overflow[f'{theme}/{vp}/{tab}'] = [o, bad]
                if tab in ('desktop', 'laptop'):
                    f = out / f'{theme}-{vp}-{tab}.png'; page.screenshot(path=str(f)); shots.append(f.name)
    R['titles'] = titles; R['titles_ok'] = all(titles[t] == 'TechForge \u00b7 ' + n for t, n in TABS.items())
    R['tailwind_classes_without_css'] = sorted(missing)[:60]; R['overflow'] = overflow; R['screenshots'] = shots
    # click-through smoke test
    page.set_viewport_size({'width': 1440, 'height': 900}); clicks = 0
    for tab in TABS:
        page.evaluate(f"switchTab('{tab}')"); page.wait_for_timeout(200)
        for i in range(30):
            els = page.query_selector_all('[data-tf-on-click]:visible')
            if i >= len(els): break
            try: els[i].click(timeout=1200); clicks += 1; page.keyboard.press('Escape'); page.wait_for_timeout(60)
            except Exception: pass
        for s in page.query_selector_all('select:visible')[:6]:
            try: s.select_option(index=1); clicks += 1
            except Exception: pass
        for s in page.query_selector_all('input[type=search]:visible,input[type=text]:visible')[:4]:
            try: s.fill('a'); clicks += 1
            except Exception: pass
    R['smoke_interactions'] = clicks
    for t in page.evaluate(JS_TOKENS):
        if TW.match(t): missing.add(t)
    R['tailwind_classes_without_css'] = sorted(missing)[:60]
    R['csp_violations_normal_use'] = sorted(set(page.evaluate('window.__csp')))[:20]
    x = page.evaluate(JS_XSS); page.wait_for_timeout(300); page.click('#xb'); page.wait_for_timeout(200)
    x['scriptsExecuted'] = page.evaluate('window.__xss'); x['alertShown'] = bool(dialogs); R['xss_probe'] = x
    R['dompurify_removed_in_normal_use'] = sorted(set(page.evaluate('window.__tfRemoved')))[:40]
    R['csp_violations_from_xss_probe_only'] = sorted(set(page.evaluate('window.__csp')))[:20]
    R['local_request_failures'] = sorted(set(localfail))[:10]
    R['external_requests_attempted'] = sorted(external)
    R['console_problems'] = sorted(set(f'{a}: {b}' for a, b in consolemsgs))[:25]; R['page_errors'] = sorted(set(pageerrors))[:15]
    b.close()
(out / 'qa-report.json').write_text(json.dumps(R, indent=2))
print(json.dumps({k: v for k, v in R.items() if k != 'screenshots'}, indent=1)[:6000])
