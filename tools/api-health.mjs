#!/usr/bin/env node
// TechForge v34.1 - API health agent (Node 18+).
// Usage: node tools/api-health.mjs [--json health.json] [--md health.md]
// Status: OK = works | WARN = server answered but refused this script (HTTP 403/429), check in the browser |
//         FAIL = unreachable or broken | INFO = optional candidate, never raises an alarm.
// Exit code 1 only when a CRITICAL check is FAIL, so GitHub Actions opens an issue on real breakage only.
import { writeFileSync } from 'node:fs';
import { createHash } from 'node:crypto';

const VERSION = 'v34.1';
const UA = `TechForge-HealthCheck/${VERSION}`;
const TIMEOUT_MS = Number(process.env.TF_TIMEOUT_MS) || 12000;
const FA_URL = 'https://cdnjs.cloudflare.com/ajax/libs/font-awesome/6.4.0/css/all.min.css';
const FA_SRI = 'sha512-iecdLmaskl7CVkqkXNQ/ZH/XLlvWZOJyj7Yy7tcenmpD1ypASozpmT/E0iPtmFIB46ZmdtAc9eNBvH0H/ZpiBw==';
// Asks for the number of shops around central Dhaka, so a server that has no Bangladesh data fails the check.
const OQ = '?data=' + encodeURIComponent('[out:json][timeout:10];node(around:3000,23.8103,90.4125)[shop];out count;');
const overpassOk = (j) => { const t = j?.elements?.[0]?.tags; return Number(t?.total ?? t?.nodes) > 0; };

// Keep in sync with TF_API_HOST_ALLOWLIST and the CSP connect-src list in the app.
const CHECKS = [
  { id: 'photon', name: 'Photon geocoder (OSM)', url: 'https://photon.komoot.io/api/?q=Dhaka&limit=1', json: true, valid: (j) => Array.isArray(j?.features), critical: true },
  { id: 'overpass-osm-fr', name: 'Overpass: openstreetmap.fr (app mirror 1)', url: 'https://overpass.openstreetmap.fr/api/interpreter' + OQ, json: true, valid: overpassOk, timeout: 20000, appMirror: true },
  { id: 'overpass-kumi', name: 'Overpass: kumi.systems (app mirror 2)', url: 'https://overpass.kumi.systems/api/interpreter' + OQ, json: true, valid: overpassOk, timeout: 20000, appMirror: true },
  { id: 'overpass-main', name: 'Overpass: overpass-api.de (app mirror 3)', url: 'https://overpass-api.de/api/interpreter' + OQ, json: true, valid: overpassOk, timeout: 20000, appMirror: true },
  { id: 'overpass-vk', name: 'Overpass: VK Maps mail.ru (app mirror 4, hosted in Russia)', url: 'https://maps.mail.ru/osm/tools/overpass/api/interpreter' + OQ, json: true, valid: overpassOk, timeout: 20000, appMirror: true },
  { id: 'overpass-private-coffee', name: 'Overpass: private.coffee (app mirror 5)', url: 'https://overpass.private.coffee/api/interpreter' + OQ, json: true, valid: overpassOk, timeout: 20000, appMirror: true },
  { id: 'opengpu-dashboard', name: 'OpenGPUBenchmarks dashboard', url: 'https://opengpubenchmarks.com/api/v1/dashboard.json', json: true, critical: true },
  { id: 'opengpu-gpus', name: 'OpenGPUBenchmarks GPU list', url: 'https://opengpubenchmarks.com/api/v1/gpus.json', json: true, critical: true },
  { id: 'pricelists', name: 'pricelists.org search', url: 'https://pricelists.org/api/v1/search?q=laptop', json: true },
  { id: 'laptoppartfinder', name: 'LaptopPartFinder models', url: 'https://laptoppartfinder.com/api/models', json: true },
  { id: 'littlebird-openapi', name: 'Little Bird OpenAPI spec', url: 'https://littlebirdelectronics.com.au/public-api/v1/openapi.json', json: true },
  { id: 'littlebird-products', name: 'Little Bird products', url: 'https://littlebirdelectronics.com.au/public-api/v1/products?q=Arduino&per_page=1', json: true, valid: (j) => Array.isArray(j?.products) },
];
const meta = (c) => ({ id: c.id, name: c.name, url: c.url, critical: !!c.critical, appMirror: !!c.appMirror });
const sleep = (ms) => new Promise((r) => setTimeout(r, ms));
const errNote = (e) => String(e?.cause?.code || e?.name || e).slice(0, 80);

async function probe(c) {
  const t0 = performance.now();
  const done = (status, note) => ({ ...meta(c), status, note, ms: Math.round(performance.now() - t0) });
  for (let attempt = 1; attempt <= 2; attempt++) {
    try {
      const r = await fetch(c.url, { headers: { 'user-agent': UA, accept: c.json ? 'application/json' : '*/*' }, signal: AbortSignal.timeout(c.timeout || TIMEOUT_MS), redirect: 'follow' });
      if (r.status === 403 || r.status === 429) return done(c.info ? 'INFO' : 'WARN', `HTTP ${r.status}: refused this script (bot rule, region or rate limit). Check in the browser.`);
      let ok = r.ok, note = `HTTP ${r.status}`;
      if (ok && c.json) {
        const text = await r.text();
        try { const j = JSON.parse(text); if (c.valid && !c.valid(j)) { ok = false; note = 'unexpected JSON shape'; } }
        catch { ok = false; note = `not JSON (${r.status} ${(r.headers.get('content-type') || 'no type').split(';')[0]}): ${text.replace(/<[^>]*>/g, ' ').replace(/\s+/g, ' ').trim().slice(0, 140)}`; }
      } else if (ok) await r.arrayBuffer();
      if (ok) return done('OK', note);
      if (attempt === 2) return done(c.info ? 'INFO' : 'FAIL', note);
    } catch (e) { if (attempt === 2) return done(c.info ? 'INFO' : 'FAIL', errNote(e)); }
    await sleep(1500);
  }
}

// The app pins Font Awesome with an SRI hash. If cdnjs ever serves different bytes, icons would silently vanish.
async function sriCheck() {
  const base = { id: 'fontawesome-sri', name: 'Font Awesome file matches pinned SRI hash', url: FA_URL, critical: true };
  const t0 = performance.now();
  try {
    const r = await fetch(FA_URL, { headers: { 'user-agent': UA }, signal: AbortSignal.timeout(TIMEOUT_MS) });
    const got = 'sha512-' + createHash('sha512').update(Buffer.from(await r.arrayBuffer())).digest('base64');
    const ok = r.ok && got === FA_SRI;
    return { ...base, status: ok ? 'OK' : 'FAIL', note: !r.ok ? `HTTP ${r.status}` : ok ? 'hash matches' : 'HASH CHANGED', ms: Math.round(performance.now() - t0) };
  } catch (e) { return { ...base, status: 'FAIL', note: errNote(e), ms: Math.round(performance.now() - t0) }; }
}

const PINNED = [['@fortawesome/fontawesome-free', '6.4.0'], ['tailwindcss', '3.4.17'], ['dompurify', '3.5.1']];
async function advisories() {
  const out = [];
  for (const [name, version] of PINNED) {
    try {
      const r = await fetch('https://api.osv.dev/v1/query', { method: 'POST', headers: { 'content-type': 'application/json', 'user-agent': UA }, body: JSON.stringify({ package: { name, ecosystem: 'npm' }, version }), signal: AbortSignal.timeout(TIMEOUT_MS) });
      const j = await r.json();
      out.push({ package: `${name}@${version}`, vulns: (j.vulns || []).map((v) => v.id) });
    } catch (e) { out.push({ package: `${name}@${version}`, error: errNote(e) }); }
  }
  return out;
}

const probed = [...(await Promise.all(CHECKS.map(probe))), await sriCheck()];
const mirrorsOk = probed.filter((r) => r.appMirror && r.status === 'OK').length;
const results = [...probed, { id: 'storefinder-any-mirror', name: 'Store Finder: at least one map server works', url: '', critical: true, appMirror: false, status: mirrorsOk ? 'OK' : 'FAIL', note: `${mirrorsOk} of ${CHECKS.filter((c) => c.appMirror).length} app map servers working`, ms: 0 }];
const osv = await advisories();
const count = (s) => results.filter((r) => r.status === s).length;
console.log(`TechForge ${VERSION} API health - ${new Date().toISOString()}`);
console.table(results.map((r) => ({ check: r.name, status: r.status, ms: r.ms, note: r.note, critical: r.critical })));
console.log(`OK ${count('OK')} | WARN ${count('WARN')} | FAIL ${count('FAIL')} | INFO ${count('INFO')}`);
for (const a of osv) console.log(a.error ? `OSV ${a.package}: lookup failed (${a.error})` : `OSV ${a.package}: ${a.vulns.length ? a.vulns.join(', ') : 'no known advisories'}`);

const arg = (flag) => { const i = process.argv.indexOf(flag); return i > -1 ? process.argv[i + 1] : null; };
if (arg('--json')) writeFileSync(arg('--json'), JSON.stringify({ version: VERSION, checkedAt: new Date().toISOString(), results, osv }, null, 2));
if (arg('--md')) {
  const rows = results.map((r) => `| ${r.status === 'FAIL' ? '**FAIL**' : r.status} | ${r.name}${r.critical ? ' (critical)' : ''} | ${r.note} | ${r.ms} ms |`).join('\n');
  const vul = osv.filter((a) => a.vulns?.length).map((a) => `- ${a.package}: ${a.vulns.join(', ')}`).join('\n') || '- none reported';
  writeFileSync(arg('--md'), `## TechForge ${VERSION} health report\n\nChecked ${new Date().toISOString()}\n\n| Status | Check | Result | Time |\n|---|---|---|---|\n${rows}\n\n### Known advisories (OSV.dev)\n${vul}\n`);
}
process.exitCode = results.some((r) => r.status === 'FAIL' && r.critical) ? 1 : 0;
