#!/usr/bin/env node
// TechForge v34.1 - build pipeline.   Usage: node tools/build.mjs
// src/techforge.source.html -> dist/TechForge_v34.1_Full_Product_Specifications.html
// (1) compiles Tailwind locally (no CDN)  (2) turns inline onclick/oninput/... into safe delegated actions
// (3) inlines DOMPurify + the v34.1 runtime  (4) writes a CSP with per-script SHA-256 hashes
//     => script-src no longer needs 'unsafe-inline' or 'unsafe-eval'.
import { readFileSync, writeFileSync, mkdirSync, existsSync } from 'node:fs';
import { gzipSync, gunzipSync } from 'node:zlib';
import { execFileSync } from 'node:child_process';
import { createHash } from 'node:crypto';

const VERSION = 'v34.1';
const OUT = `dist/TechForge_${VERSION}_Full_Product_Specifications.html`;
const fail = (m) => { console.error('BUILD FAILED: ' + m); process.exit(1); };
const sha = (t) => createHash('sha256').update(t).digest('base64');
const source = readFileSync('src/techforge.source.html', 'utf8').replace(/\r\n?/g, '\n');
let html = source;
const report = { version: VERSION };

// 1. Tailwind: drop the CDN tag and its inline config, compile real CSS
{
  const cdn = html.match(/(?:<!--\s*Tailwind CSS\s*-->\s*)?<script src="https:\/\/cdn\.tailwindcss\.com"><\/script>/);
  if (!cdn) fail('Tailwind CDN tag not found');
  html = html.replace(cdn[0], '');
  const i = html.indexOf('tailwind.config');
  if (i < 0) fail('inline Tailwind config not found');
  const a = html.lastIndexOf('<script', i), b = html.indexOf('</script>', i) + 9;
  if (b - a > 3000) fail('Tailwind config block unexpectedly large');
  html = html.slice(0, a) + html.slice(b);
  mkdirSync('build', { recursive: true });
  writeFileSync('build/content.html', html);
  writeFileSync('build/tw.in.css', '@tailwind base;\n@tailwind components;\n@tailwind utilities;\n');
  execFileSync('node_modules/.bin/tailwindcss', ['-c', 'tools/tailwind.config.cjs', '-i', 'build/tw.in.css', '-o', 'build/tw.out.css', '--minify'], { stdio: 'pipe' });
  const css = readFileSync('build/tw.out.css', 'utf8');
  report.tailwindCssBytes = css.length;
  // appended last in <head>, exactly where the CDN used to inject its styles (keeps the cascade identical)
  html = html.replace('</head>', () => `<style id="tf-tailwind-v34.1">${css}</style>\n</head>`);
}

// 2. inline handlers -> data-tf-on-* (executed by the runtime's strict, allow-listed parser)
const allow = new Set(['tfSetValue', 'tfCopyValue', 'tfScrollIntoView', 'tfKeyEnter']);
{
  const q = "(\\\\?')";
  const rewrites = [
    [new RegExp(`document\\.getElementById\\(${q}([\\w-]+)\\1\\)\\?\\.scrollIntoView\\(\\{behavior:\\1(\\w+)\\1,block:\\1(\\w+)\\1\\}\\)`, 'g'), (m, Q, id, bh, bl) => `tfScrollIntoView(${Q}${id}${Q},${Q}${bh}${Q},${Q}${bl}${Q})`],
    [new RegExp(`document\\.getElementById\\(${q}([\\w-]+)\\1\\)\\.value=this\\.value`, 'g'), (m, Q, id) => `tfSetValue(${Q}${id}${Q},this.value)`],
    [new RegExp(`if\\(event\\.key===${q}Enter\\1\\) refreshLivePrices\\(\\)`, 'g'), (m, Q) => `tfKeyEnter(event,${Q}refreshLivePrices${Q})`],
    [new RegExp(`document\\.getElementById\\(${q}price-country\\1\\)\\.value=document\\.getElementById\\(\\1price-country-inline\\1\\)\\.value;`, 'g'), (m, Q) => `tfCopyValue(${Q}price-country-inline${Q},${Q}price-country${Q});`],
  ];
  for (const [re, fn] of rewrites) html = html.replace(re, fn);
  let n = 0;
  html = html.replace(/(\s)on(click|input|change|submit|keydown)=(\\?)(["'])((?:(?!\3\4)[\s\S])*?)\3\4/g, (m, ws, ev, bs, qt, code) => {
    n++;
    for (const stmt of code.replace(/\\(['"\\])/g, '$1').split(';')) {
      const f = /^\s*([A-Za-z_$][\w$]*)\s*\(/.exec(stmt);
      if (!f) fail(`unparsable handler: ${stmt.slice(0, 80)}`);
      allow.add(f[1]);
    }
    return `${ws}data-tf-on-${ev}=${bs}${qt}${code}${bs}${qt}`;
  });
  const left = html.match(/\son[a-z]+=\\?["']/g);
  if (left) fail(`inline handlers left over: ${[...new Set(left)].join(' ')}`);
  report.handlersConverted = n; report.allowedActions = allow.size;
}

// 3. DOMPurify + runtime + CSP with script hashes
{
  let purify = readFileSync('node_modules/dompurify/dist/purify.min.js', 'utf8').replace(/\n?\/\/# sourceMappingURL=.*$/m, '');
  purify = purify.replace(/<\/script/gi, '<\\/script');
  const rt = readFileSync('tools/runtime.js', 'utf8').replace('/*__ALLOW__*/[]', JSON.stringify([...allow].sort()));
  const metaRe = /<meta http-equiv="Content-Security-Policy"[^>]*>/;
  const m = html.match(metaRe);
  if (!m) fail('CSP meta not found');
  const csp0 = m[0].match(/content="([^"]+)"/)[1];
  html = html.replace(metaRe, () => `__CSP__\n<script id="tf-dompurify">${purify}</script>\n<script id="tf-v34.1-runtime">${rt}</script>`);
  const hashes = [...new Set([...html.matchAll(/<script(?![^>]*\ssrc=)[^>]*>([\s\S]*?)<\/script>/g)].map((x) => `'sha256-${sha(x[1])}'`))];
  const csp = csp0.replace(/script-src[^;]*/, `script-src 'self' ${hashes.join(' ')}`);
  html = html.replace('__CSP__', () => `<meta http-equiv="Content-Security-Policy" content="${csp}">`);
  report.scriptHashes = hashes.length;
  report.cspScriptSrcHasUnsafe = /script-src[^;]*'unsafe-/.test(csp);
}

// 4. bundled benchmark snapshot (gzip + base64): the offline fallback when the live API is unreachable.
// The compressed copy is COMMITTED (written by tools/bench-agent.mjs) and embedded as-is: compressing here would
// make the output depend on the local zlib version and break the CI check that dist/ matches src/.
{
  const f = 'data/opengpubenchmarks.dashboard.json';
  if (existsSync(f)) {
    const raw = readFileSync(f), z = f + '.gz.b64';
    const gen = JSON.parse(raw.toString('utf8')).metadata?.generated_at ?? '';
    let b64 = existsSync(z) ? readFileSync(z, 'utf8').trim() : '', fresh = false;
    try { fresh = !!b64 && gunzipSync(Buffer.from(b64, 'base64')).equals(raw); } catch { fresh = false; }
    if (!fresh) {   // the committed copy is missing or does not match the snapshot: rebuild it and tell the human to commit it
      b64 = gzipSync(raw, { level: 9 }).toString('base64'); writeFileSync(z, b64 + '\n');
      console.warn(`WARNING: ${z} was missing or stale and has been rewritten. Commit it so builds stay reproducible.`);
    }
    report.snapshotCopyReproducible = fresh;
    const at = html.lastIndexOf('</body>');   // the LAST one: DOMPurify's own source contains the text "</body>"
    if (at < 0) fail('closing </body> not found');
    html = html.slice(0, at) + `<script type="application/octet-stream" id="tf-bench-snapshot" data-encoding="gzip+base64" data-generated-at="${gen}">${b64}</script>\n` + html.slice(at);
    report.bundledSnapshotKB = Math.round(b64.length / 1024); report.bundledSnapshotGeneratedAt = gen;
  } else report.bundledSnapshot = 'none (run tools/bench-agent.mjs first)';
}

// 5. version stamps
html = html.replace(/^<!doctype html>/i, (d) => `${d}\n<!-- TechForge ${VERSION} - hardened build - source sha256 ${sha(source)} -->`);
html = html.replace(/<meta name="techforge-release" content="[^"]*">/, `<meta name="techforge-release" content="${VERSION}-hardened-build">`);
html = html.replace(/<meta name="techforge-release-notes" content="[^"]*">/, `<meta name="techforge-release-notes" content="${VERSION}: local Tailwind build, no inline-script or eval allowance in the CSP, DOMPurify on every HTML write.">`);
mkdirSync('dist', { recursive: true });
writeFileSync(OUT, html);
report.outputBytes = Buffer.byteLength(html);
console.log(JSON.stringify(report, null, 2));
