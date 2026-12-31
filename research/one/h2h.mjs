// Score Curve, Curve Hover, One (and any candidate) on the cases from h2h_cases.py.
// node research/one/h2h.mjs cases.jsonl [preds.json]
import { readFileSync, writeFileSync } from 'node:fs';
import { fitCurve } from '../../src/curve.js';
import { hover } from '../../src/hover.js';
import { fitOne, fitHead } from '../../src/one.js';
import { BUILTIN } from '../../src/models.js';

const w = (kind) => BUILTIN.find((m) => m.kind === kind).weights;
const curve = w('speed-curve'), hw = w('curve-hover'), ow = w('unified-curve');
const rows = readFileSync(process.argv[2], 'utf8').trim().split('\n').map(JSON.parse);
const out = rows.map((c) => {
  const { m, sec, male, age, races, runs, id } = c;
  const recent = races.filter((r) => r.days <= 730);
  return {
    id, m, sec,
    curve: fitCurve(curve, recent, male)?.predict(m, 'road')?.sec,
    hover: hover(hw, curve, { races: recent, runs, male, age })?.predict(m, 'road')?.sec,
    one: fitHead(ow, { races: recent, runs, male })?.predict(m, 'road')?.sec,
    one2: fitOne(ow, { races: recent, runs, male, age })?.predict(m, 'road')?.sec,
  };
});
if (process.argv[3]) writeFileSync(process.argv[3], JSON.stringify(out));
const names = ['curve', 'hover', 'one', 'one2'];
const score = (set, label) => {
  const ok = set.filter((r) => names.every((k) => r[k] > 0));
  if (!ok.length) return;
  const mean = (a) => a.reduce((x, y) => x + y, 0) / a.length;
  console.log(label.padEnd(10), String(ok.length).padStart(5), ...names.map((k) => `${k} ${mean(ok.map((r) => 100 * Math.abs(r[k] / r.sec - 1))).toFixed(3)} (bias ${mean(ok.map((r) => 100 * (r[k] / r.sec - 1))).toFixed(2)})`));
};
console.log('unanswered', Object.fromEntries(names.map((k) => [k, out.filter((r) => !(r[k] > 0)).length])), 'of', out.length);
score(out, 'all');
for (const [label, lo, hi] of [['5K', 0, 7000], ['10K', 7000, 16000], ['half', 16000, 30000], ['marathon', 30000, 5e4]]) score(out.filter((r) => r.m >= lo && r.m < hi), label);
