#!/usr/bin/env node
// TechForge v34.1 - Lighthouse gate. Usage: node tools/lh-gate.mjs lh.json tools/lighthouse-budget.json
import { readFileSync } from 'node:fs';
const [, , reportPath = 'lh.json', budgetPath = 'tools/lighthouse-budget.json'] = process.argv;
const report = JSON.parse(readFileSync(reportPath, 'utf8'));
const budget = JSON.parse(readFileSync(budgetPath, 'utf8'));
let failed = 0;
console.log(`TechForge ${budget.release} Lighthouse gate`);
for (const [cat, min] of Object.entries(budget.minScores)) {
  const got = Math.round((report.categories[cat]?.score ?? 0) * 100);
  const ok = got >= min; if (!ok) failed++;
  console.log(`${ok ? 'PASS' : 'FAIL'}  ${cat.padEnd(15)} ${String(got).padStart(3)}  (minimum ${min})`);
}
process.exit(failed ? 1 : 0);
