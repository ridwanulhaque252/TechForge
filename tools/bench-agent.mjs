#!/usr/bin/env node
// TechForge v34.1 - benchmark data agent (Node 18+).
// Downloads the Open GPU Benchmarks dashboard + GPU list, refuses anything that would break TechForge's honesty
// rules (synthetic data, wrong licence, impossible numbers, truncated downloads), compares with the saved snapshot,
// and writes a new snapshot plus a human-readable report ONLY when the real data changed.
// Usage: node tools/bench-agent.mjs [--out data] [--report data/bench-report.md] [--from-dir folder]
// Exit codes: 0 = nothing new | 10 = new valid data written (workflow opens a pull request)
//             2 = validation failed (workflow opens an issue; the old snapshot stays untouched)
//             3 = source unreachable (skip quietly; the health agent raises that alarm)
import { readFileSync, writeFileSync, mkdirSync, existsSync } from 'node:fs';
import { gzipSync } from 'node:zlib';
import { join } from 'node:path';

const VERSION = 'v34.1';
const URLS = { dashboard: 'https://opengpubenchmarks.com/api/v1/dashboard.json', gpus: 'https://opengpubenchmarks.com/api/v1/gpus.json' };
const KNOWN_SCHEMAS = new Set(['0.22']);   // a new schema version is let through but flagged for human review
const MAX_DROP = 0.2;                       // refuse snapshots that lose more than 20% of their records
const STALE_DAYS = 120, CHANGE_PCT = 5;
const arg = (n, d = null) => { const i = process.argv.indexOf(n); return i > -1 ? process.argv[i + 1] : d; };
const OUT = arg('--out', 'data'), REPORT = arg('--report'), FROM = arg('--from-dir');
const F = { dash: join(OUT, 'opengpubenchmarks.dashboard.json'), idx: join(OUT, 'opengpubenchmarks.gpus-index.json'), prov: join(OUT, 'opengpubenchmarks.provenance.json') };
const say = (md) => { if (REPORT) { mkdirSync(join(REPORT, '..'), { recursive: true }); writeFileSync(REPORT, md); } };

async function load(name) {
  if (FROM) return JSON.parse(readFileSync(join(FROM, name + '.json'), 'utf8'));
  let last;
  for (let a = 1; a <= 3; a++) {
    try {
      const r = await fetch(URLS[name], { headers: { 'user-agent': `TechForge-BenchAgent/${VERSION}`, accept: 'application/json' }, signal: AbortSignal.timeout(30000) });
      if (!r.ok) throw new Error(`HTTP ${r.status}`);
      return JSON.parse(await r.text());
    } catch (e) { last = e; await new Promise((res) => setTimeout(res, 2000 * a)); }
  }
  throw new Error(`${name}.json could not be downloaded: ${last?.message || last}`);
}

const norm = (s) => String(s ?? '').replace(/[\s_-]/g, '').toLowerCase();
const licenceOk = (o) => norm(o?._license?.name || o?.metadata?.license?.id) === 'ccby4.0' || String(o?._license?.url || o?.metadata?.license?.url || '') === 'https://creativecommons.org/licenses/by/4.0/';
const fpsOf = (r) => Number(r?.metrics?.avg_fps ?? r?.avg_fps);
const isSyn = (r) => String(r?.game_type ?? r?.benchmark_type) === 'synthetic';   // synthetic scenes are kept, but TechForge never shows them as game FPS

function validate(d, g, prev) {
  const errors = [], warnings = [];
  if (!d || !Array.isArray(d.records) || !Array.isArray(d.games)) errors.push('dashboard.json: unexpected schema (records or games missing)');
  if (!g || !Array.isArray(g.gpus)) errors.push('gpus.json: unexpected schema (gpus missing)');
  if (errors.length) return { errors, warnings, stats: {} };
  if (d.metadata?.synthetic_data === true || d._source?.synthetic_data === true) errors.push('the publisher marks dashboard.json as synthetic data');
  if (g.metadata?.synthetic_data === true) errors.push('the publisher marks gpus.json as synthetic data');
  if (!licenceOk(d)) errors.push('dashboard.json does not declare the CC BY 4.0 licence');
  if (!licenceOk(g)) errors.push('gpus.json does not declare the CC BY 4.0 licence');
  const sv = String(d.metadata?.schema_version ?? '');
  if (!KNOWN_SCHEMAS.has(sv)) warnings.push(`schema_version ${sv || '(missing)'} is new: review the diff carefully before merging`);
  const gameIds = new Set(d.games.map((x) => x.id)), gpuIds = new Set(g.gpus.map((x) => x.id));
  let bad = 0; const samples = []; const ids = new Set();
  const flag = (r, why) => { bad++; if (samples.length < 6) samples.push(`${r?.id ?? '(no id)'}: ${why}`); };
  for (const r of d.records) {
    const m = (k) => { const x = r?.metrics?.[k] ?? r?.[k]; return x == null ? null : Number(x); };
    const fps = fpsOf(r), p1 = m('p1_low'), p5 = m('p5_low'), lo = m('min_fps'), hi = m('max_fps');
    if (!r?.id || !r.gpu_id || !r.game_id) flag(r, 'missing id, gpu_id or game_id');
    else if (ids.has(r.id)) flag(r, 'duplicate record id'); else ids.add(r.id);
    if (!(fps > 0 && fps < (isSyn(r) ? 20000 : 2000))) flag(r, `implausible avg_fps ${fps}${isSyn(r) ? ' (synthetic scene)' : ''}`);
    else {  // only rules that hold for every record in the real data (min_fps <= p1_low does NOT, so it is not enforced)
      const T = 1.01;
      if (p1 != null && !(p1 > 0 && p1 <= fps * T)) flag(r, `p1_low ${p1} is not between 0 and avg_fps ${fps}`);
      else if (p5 != null && !(p5 > 0 && p5 <= fps * T)) flag(r, `p5_low ${p5} is not between 0 and avg_fps ${fps}`);
      else if (p1 != null && p5 != null && p1 > p5 * T) flag(r, `p1_low ${p1} is above p5_low ${p5}`);
      else if (lo != null && lo > fps * T) flag(r, `min_fps ${lo} is above avg_fps ${fps}`);
      else if (hi != null && hi * T < fps) flag(r, `max_fps ${hi} is below avg_fps ${fps}`);
    }
    if (!['official', 'community'].includes(String(r?.source))) flag(r, `unknown source ${r?.source}`);
    if (r?.synthetic === true || r?.is_synthetic === true) flag(r, 'record flagged synthetic');
    if (Number.isNaN(Date.parse(r?.date))) flag(r, `bad date ${r?.date}`);
  }
  if (bad) errors.push(`${bad} of ${d.records.length} records fail sanity checks, e.g. ${samples.join('; ')}`);
  const mg = [...new Set(d.records.map((r) => r.game_id))].filter((x) => !gameIds.has(x));
  const mp = [...new Set(d.records.map((r) => r.gpu_id))].filter((x) => !gpuIds.has(x));
  if (mg.length) warnings.push(`records reference games missing from games[]: ${mg.join(', ')}`);
  if (mp.length) warnings.push(`records reference GPUs missing from gpus.json: ${mp.join(', ')}`);
  if (prev?.records?.length && d.records.length < prev.records.length * (1 - MAX_DROP)) errors.push(`records dropped from ${prev.records.length} to ${d.records.length} (more than ${MAX_DROP * 100}%): this looks like a truncated download`);
  const gen = Date.parse(d.metadata?.generated_at ?? d._source?.generated_at);
  const ageDays = Number.isNaN(gen) ? null : Math.round((Date.now() - gen) / 864e5);
  if (ageDays === null) warnings.push('the dataset has no generated_at timestamp');
  else if (ageDays > STALE_DAYS) warnings.push(`the dataset is ${ageDays} days old: the publisher may have stopped updating`);
  const dates = d.records.map((r) => r.date).sort();
  const stats = { records: d.records.length, synthetic: d.records.filter(isSyn).length, official: d.records.filter((r) => r.source === 'official').length, community: d.records.filter((r) => r.source === 'community').length, gpusListed: g.gpus.length, gpusWithRecords: new Set(d.records.map((r) => r.gpu_id)).size, games: d.games.length, firstDate: dates[0], lastDate: dates.at(-1), ageDays, schema: sv, release: d.metadata?.release_version, commit: d.metadata?.commit };
  return { errors, warnings, stats };
}

function diff(prev, next) {
  if (!prev) return { first: true, added: next.records.length, removed: 0, changed: [], newGpus: [...new Set(next.records.map((r) => r.gpu_name))], goneGpus: [], meta: [] };
  const pm = new Map(prev.records.map((r) => [r.id, r])), nm = new Map(next.records.map((r) => [r.id, r]));
  const changed = [];
  for (const [k, n] of nm) { const p = pm.get(k); if (!p) continue; const a = fpsOf(p), b = fpsOf(n); if (a > 0 && Math.abs(b - a) / a * 100 >= CHANGE_PCT) changed.push(`${n.gpu_name} / ${n.game} ${n.resolution} ${n.graphics_preset}: ${a} -> ${b} fps`); }
  const pg = new Set(prev.records.map((r) => r.gpu_name)), ng = new Set(next.records.map((r) => r.gpu_name));
  return { first: false, added: [...nm.keys()].filter((k) => !pm.has(k)).length, removed: [...pm.keys()].filter((k) => !nm.has(k)).length, changed, newGpus: [...ng].filter((x) => !pg.has(x)), goneGpus: [...pg].filter((x) => !ng.has(x)), meta: ['release_version', 'schema_version', 'commit'].filter((k) => prev.metadata?.[k] !== next.metadata?.[k]).map((k) => `${k}: ${prev.metadata?.[k]} -> ${next.metadata?.[k]}`) };
}
const canon = (o) => JSON.stringify(o, (k, v) => (k === 'generated_at' ? null : v));
const list = (a, n = 12) => a.slice(0, n).map((x) => `- ${x}`).join('\n') + (a.length > n ? `\n- ...and ${a.length - n} more` : '');

let dash, gpus;
try { [dash, gpus] = await Promise.all([load('dashboard'), load('gpus')]); }
catch (e) { say(`## TechForge ${VERSION} benchmark data refresh skipped\n\nThe source could not be reached: ${e.message}\n\nThe existing snapshot stays in use. The API health agent raises the alarm if this lasts.\n`); console.log('source unreachable:', e.message); process.exit(3); }

const prev = existsSync(F.dash) ? JSON.parse(readFileSync(F.dash, 'utf8')) : null;
const v = validate(dash, gpus, prev);
if (v.errors.length) {
  say(`## TechForge ${VERSION} benchmark data FAILED validation\n\nThe snapshot was NOT updated. The app keeps using the previous snapshot, so nothing breaks for users.\n\n### Errors\n${list(v.errors)}\n${v.warnings.length ? `\n### Warnings\n${list(v.warnings)}\n` : ''}\nSource: ${URLS.dashboard}\n`);
  console.log('VALIDATION FAILED:\n' + v.errors.join('\n')); process.exit(2);
}
const idx = gpus.gpus.map((x) => ({ id: x.id, name: x.identity?.name ?? null, vendor: x.identity?.gpu_vendor ?? null, partner: x.identity?.board_partner ?? null, codename: x.identity?.codename ?? null, form_factor: x.classification?.form_factor ?? null, architecture: x.classification?.architecture ?? null, vram_gb: x.memory?.capacity_gb ?? null, memory_type: x.memory?.type ?? null, tdp_w: x.power?.tdp_w ?? null, official_runs: x.official?.run_count ?? 0, community_runs: x.community?.run_count ?? 0 }));
const idxText = JSON.stringify(idx, null, 2) + '\n';
const changed = !prev || canon(prev) !== canon(dash) || (existsSync(F.idx) ? readFileSync(F.idx, 'utf8') : '') !== idxText;
if (!changed) { say(`## TechForge ${VERSION} benchmark data: no change\n\nChecked ${new Date().toISOString()}. The published data is identical to the saved snapshot.\n`); console.log('no change'); process.exit(0); }

const df = diff(prev, dash), s = v.stats;
mkdirSync(OUT, { recursive: true });
const dashText = JSON.stringify(dash, null, 2) + '\n';
writeFileSync(F.dash, dashText);
// compressed copy for the bundled fallback: committed, so the app build is byte-for-byte reproducible anywhere
writeFileSync(F.dash + '.gz.b64', gzipSync(Buffer.from(dashText), { level: 9 }).toString('base64') + '\n');
writeFileSync(F.idx, idxText);
writeFileSync(F.prov, JSON.stringify({ agent: VERSION, source: 'https://opengpubenchmarks.com', fetchedAt: new Date().toISOString(), datasetGeneratedAt: dash.metadata?.generated_at ?? null, schemaVersion: s.schema, releaseVersion: s.release, commit: s.commit, licence: 'CC-BY-4.0', attribution: 'Open GPU Benchmarks', records: s.records, gpusWithRecords: s.gpusWithRecords, gpusListed: s.gpusListed }, null, 2) + '\n');
say(`## TechForge ${VERSION} benchmark data refresh

Source: [Open GPU Benchmarks](https://opengpubenchmarks.com) (CC BY 4.0). Dataset timestamp ${dash.metadata?.generated_at}, release ${s.release}, schema ${s.schema}, commit ${s.commit}.

| Records | Synthetic scenes (never shown as game FPS) | Official | Community | GPUs with records | GPUs listed | Games | Run dates |
|---|---|---|---|---|---|---|---|
| ${s.records} | ${s.synthetic} | ${s.official} | ${s.community} | ${s.gpusWithRecords} | ${s.gpusListed} | ${s.games} | ${s.firstDate} to ${s.lastDate} |

### What changed
${df.first ? '- First snapshot (nothing to compare with).' : `- Records added: ${df.added}, removed: ${df.removed}, changed by ${CHANGE_PCT}% or more: ${df.changed.length}`}
${df.newGpus.length ? `- New GPUs with records: ${df.newGpus.join(', ')}` : ''}${df.goneGpus.length ? `\n- GPUs that lost all records: ${df.goneGpus.join(', ')}` : ''}${df.meta.length ? `\n- Publisher metadata: ${df.meta.join('; ')}` : ''}
${df.changed.length ? `\n### Big changes\n${list(df.changed, 15)}\n` : ''}${v.warnings.length ? `\n### Warnings\n${list(v.warnings)}\n` : ''}
### Review checklist
- [ ] Skim the diff of \`data/opengpubenchmarks.dashboard.json\`
- [ ] The CI run (QA and Lighthouse) is green
- [ ] Merge: the rebuilt app ships this snapshot as its offline fallback

Attribution (required by the licence): Open GPU Benchmarks, https://opengpubenchmarks.com, CC BY 4.0.
`);
console.log(`new data written: ${s.records} records (${s.synthetic} synthetic scenes), ${s.gpusWithRecords} GPUs with records (${dash.metadata?.generated_at})`);
process.exit(10);
