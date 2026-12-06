// Predict a list of cases with Kestrel's own evaluator (src/models.js predictEvent), for the Python study scripts.
//   node run_model.mjs <model file | built-in slug> <cases.json> <out.json>
// A case is { prs: [{ key, m, sec, surf }], ev: { key, m, surf }, sex, ... }; the output keeps every field but prs and
// adds sec, lo and hi (null when the model gives no answer).
import { readFileSync, writeFileSync } from 'node:fs';
import { BUILTIN, predictEvent } from '../../src/models.js';

const [model, casesFile, outFile] = process.argv.slice(2);
const m = model.endsWith('.json') ? JSON.parse(readFileSync(model)) : BUILTIN.find((b) => b.slug === model);
if (!m) throw new Error(`no model ${model}`);
const out = JSON.parse(readFileSync(casesFile)).map(({ prs, ...c }) => {
  const r = predictEvent(m, prs, c.ev, c.sex || '');
  return { ...c, sec: r?.sec ?? null, lo: r?.lo ?? null, hi: r?.hi ?? null };
});
writeFileSync(outFile, JSON.stringify(out));
