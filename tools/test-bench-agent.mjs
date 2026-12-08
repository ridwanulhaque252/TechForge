#!/usr/bin/env node
// TechForge v34.1 - tests for the benchmark data agent. Feeds it good data and deliberately broken data and
// checks the exit code each time. Usage: node tools/test-bench-agent.mjs
import { spawnSync } from 'node:child_process';
import { mkdtempSync, writeFileSync, readFileSync, existsSync } from 'node:fs';
import { gunzipSync } from 'node:zlib';
import { tmpdir } from 'node:os';
import { join } from 'node:path';

const rec = (i, over = {}) => ({ id: `r${i}`, source: 'official', gpu_id: 'gpu1', gpu_name: 'Test GPU', game_id: 'g1', game: 'Game One', resolution: '1080p', graphics_preset: 'High', date: '2026-11-01', metrics: { avg_fps: 100 + i, p1_low: 80 + i }, ...over });
const dash = (o = {}, n = 10) => ({ _license: { name: 'CC-BY-4.0', url: 'https://creativecommons.org/licenses/by/4.0/' }, _source: { generated_at: '2026-12-01T00:00:00Z' }, metadata: { schema_version: '0.22', release_version: '1', commit: 'abc', generated_at: '2026-12-01T00:00:00Z', synthetic_data: false, license: { id: 'CC-BY-4.0' } }, games: [{ id: 'g1', name: 'Game One' }], records: Array.from({ length: n }, (_, i) => rec(i)), ...o });
const gpus = (o = {}) => ({ _license: { name: 'CC-BY-4.0' }, metadata: { synthetic_data: false }, gpus: [{ id: 'gpu1', identity: { name: 'Test GPU', gpu_vendor: 'x' }, official: { run_count: 10 }, community: { run_count: 0 } }], ...o });
const out = mkdtempSync(join(tmpdir(), 'tf-out-'));
let pass = 0, fail = 0;
function run(label, d, g, expect, check) {
  const dir = mkdtempSync(join(tmpdir(), 'tf-in-'));
  writeFileSync(join(dir, 'dashboard.json'), JSON.stringify(d)); writeFileSync(join(dir, 'gpus.json'), JSON.stringify(g));
  const rep = join(out, 'report.md');
  const r = spawnSync(process.execPath, ['tools/bench-agent.mjs', '--from-dir', dir, '--out', out, '--report', rep], { encoding: 'utf8' });
  const ok = r.status === expect && (!check || check(existsSync(rep) ? readFileSync(rep, 'utf8') : ''));
  console.log(`${ok ? 'PASS' : 'FAIL'}  ${label} (exit ${r.status}, expected ${expect})`); ok ? pass++ : fail++;
}
run('first valid snapshot is written', dash(), gpus(), 10, (m) => m.includes('First snapshot'));
{ const z = join(out, 'opengpubenchmarks.dashboard.json.gz.b64'), j = join(out, 'opengpubenchmarks.dashboard.json');
  const ok = existsSync(z) && gunzipSync(Buffer.from(readFileSync(z, 'utf8').trim(), 'base64')).equals(readFileSync(j));
  console.log(`${ok ? 'PASS' : 'FAIL'}  the compressed copy for the bundled fallback is written and matches the snapshot`); ok ? pass++ : fail++; }
run('same data, new timestamp only: no change', dash({ _source: { generated_at: '2027-01-01T00:00:00Z' }, metadata: { ...dash().metadata, generated_at: '2027-01-01T00:00:00Z' } }), gpus(), 0);
run('one fps value moved 20 percent: change reported', dash({ records: dash().records.map((r, i) => (i === 3 ? rec(3, { metrics: { avg_fps: 160, p1_low: 90 } }) : r)) }), gpus(), 10, (m) => m.includes('103 -> 160'));
run('a synthetic scene at 5000 fps is fine (kept, flagged synthetic)', dash({ records: [...dash().records.slice(0, 9), rec(9, { game_type: 'synthetic', metrics: { avg_fps: 5000, p1_low: 4000 } })] }), gpus(), 10);
run('a real game at 5000 fps is refused', dash({ records: [...dash().records.slice(0, 9), rec(9, { game_type: 'game', metrics: { avg_fps: 5000, p1_low: 4000 } })] }), gpus(), 2);
run('synthetic data is refused', dash({ metadata: { ...dash().metadata, synthetic_data: true } }), gpus(), 2);
run('wrong licence is refused', dash({ _license: { name: 'CC-BY-NC-4.0', url: 'https://example.com' }, metadata: { ...dash().metadata, license: { id: 'CC-BY-NC-4.0' } } }), gpus(), 2);
run('truncated download (half the records) is refused', dash({}, 5), gpus(), 2, (m) => m.includes('truncated'));
run('impossible fps is refused', dash({ records: [rec(0, { metrics: { avg_fps: -4, p1_low: 1 } }), ...dash().records.slice(1)] }), gpus(), 2);
run('1 percent low above average is refused', dash({ records: [rec(0, { metrics: { avg_fps: 100, p1_low: 150 } }), ...dash().records.slice(1)] }), gpus(), 2);
run('unknown source type is refused', dash({ records: [rec(0, { source: 'scraped' }), ...dash().records.slice(1)] }), gpus(), 2);
run('broken schema is refused', { records: 'nope' }, gpus(), 2);
run('new schema version passes with a warning', dash({ metadata: { ...dash().metadata, schema_version: '0.30' } }), gpus(), 10, (m) => m.includes('schema_version 0.30'));
console.log(`\n${pass} passed, ${fail} failed`); process.exit(fail ? 1 : 0);
