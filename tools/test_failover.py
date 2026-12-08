#!/usr/bin/env python3
"""TechForge v34.1 - Store Finder failover test (real Chromium, simulated outages).
Usage: python tools/test_failover.py dist/TechForge_v34.1_Full_Product_Specifications.html
Simulates a bad day on the public map servers: openstreetmap.fr = HTTP 502, kumi = an error page (not JSON),
overpass-api.de = hangs and never answers, VK Maps = healthy. Checks that results still arrive about 5 s in
(the 'start the next server if one is slow' rule), that the dead servers are remembered, and that the NEXT
search goes straight to the healthy server."""
import json, pathlib, sys, time
from playwright.sync_api import sync_playwright
f = pathlib.Path(sys.argv[1]).resolve()
CORS = {'access-control-allow-origin': '*', 'content-type': 'application/json'}
HTML = {'access-control-allow-origin': '*', 'content-type': 'text/html'}
PHOTON = {'features': [{'type': 'Feature', 'geometry': {'type': 'Point', 'coordinates': [90.4125, 23.8103]}, 'properties': {'name': 'Dhaka', 'country': 'Bangladesh', 'countrycode': 'BD', 'osm_key': 'place', 'osm_value': 'city', 'type': 'city'}}]}
SHOP = {'elements': [{'type': 'node', 'id': 101, 'lat': 23.8112, 'lon': 90.4128, 'tags': {'name': 'Test Computer Shop', 'shop': 'computer'}}]}
calls, held, secs = [], [], []
def route(r):
    u = r.request.url
    if u.startswith(('file:', 'data:', 'blob:')): return r.continue_()
    if 'photon.komoot.io' in u: return r.fulfill(status=200, headers=CORS, body=json.dumps(PHOTON))
    if 'overpass.openstreetmap.fr' in u: calls.append('osm.fr'); return r.fulfill(status=502, headers=CORS, body='{}')
    if 'overpass.kumi.systems' in u: calls.append('kumi'); return r.fulfill(status=200, headers=HTML, body='<?xml version="1.0"?><!DOCTYPE html><title>OSM3S Response</title>')
    if 'overpass-api.de' in u: calls.append('main'); held.append(r); return  # never answers until released
    if 'maps.mail.ru' in u: calls.append('vk'); return r.fulfill(status=200, headers=CORS, body=json.dumps(SHOP))
    if 'overpass.private.coffee' in u: calls.append('private.coffee'); return r.fulfill(status=500, headers=CORS, body='{}')
    r.abort()
with sync_playwright() as p:
    b = p.chromium.launch(args=['--no-sandbox']); ctx = b.new_context(viewport={'width': 1440, 'height': 900}); ctx.route('**/*', route)
    pg = ctx.new_page(); errs = []; pg.on('pageerror', lambda e: errs.append(str(e)[:150]))
    pg.goto(f.as_uri()); pg.wait_for_timeout(1500); pg.evaluate("switchTab('stores')")
    def search(radius_index):
        pg.fill('#store-city', 'Dhaka')
        for sel in ({'label': 'Bangladesh'}, {'value': 'BD'}):
            try: pg.select_option('#store-country', **sel); break
            except Exception: pass
        try: pg.select_option('#store-radius', index=radius_index)
        except Exception: pass
        calls.clear(); t0 = time.time(); pg.click('#store-search-button'); found = False
        for _ in range(200):  # poll: wait_for_function would be blocked by the strict CSP, which is what we want
            if '1 community-mapped listing' in pg.evaluate('() => document.body.innerText'): found = True; break
            pg.wait_for_timeout(250)
        secs.append(round(time.time() - t0, 1)); return found, list(calls)
    found1, order1 = search(0)
    named = 'Map data via maps.mail.ru' in pg.evaluate('() => document.body.innerText')
    still_waiting = len(held)
    for r in held: r.fulfill(status=502, headers=CORS, body='{}')
    held.clear(); pg.wait_for_timeout(800)
    health = json.loads(pg.evaluate("localStorage.getItem('techforge-overpass-health')") or '{}')
    found2, order2 = search(1)
    b.close()
mem = {k.split('/')[2]: sorted(v) for k, v in health.items()}
ok = (found1 and found2 and order1 == ['osm.fr', 'kumi', 'main', 'vk'] and 4.5 <= secs[0] <= 9 and still_waiting == 1 and named
      and order2 == ['vk'] and secs[1] < 3 and mem.get('maps.mail.ru') == ['ok']
      and all(mem.get(h) == ['fail'] for h in ('overpass.openstreetmap.fr', 'overpass.kumi.systems', 'overpass-api.de')) and not errs)
print(json.dumps({'search1_listing_shown': found1, 'search1_server_order': order1, 'main_still_hanging_when_vk_won': still_waiting == 1, 'status_line_names_server': named, 'health_remembered': mem, 'search2_listing_shown': found2, 'search2_server_order': order2, 'seconds': secs, 'page_errors': errs, 'PASS': ok}))
sys.exit(0 if ok else 1)
