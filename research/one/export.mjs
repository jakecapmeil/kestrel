// Put three newly trained adjustments into the packaged model. The race curve, the
// load curve and Hover stay as they are (races: research/one/races/export.py). No athlete rows.
import { readFileSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
const output = new URL('../../models/kestrel-lift-1.0.json', import.meta.url);
const file = JSON.parse(readFileSync(output));
file.weights.heads = JSON.parse(readFileSync(join(process.argv[2], 'masked', 'heads.json')));
const count = (v) => typeof v === 'number' ? 1 : v && typeof v === 'object' ? Object.values(v).reduce((n, x) => n + count(x), 0) : 0;
writeFileSync(output, JSON.stringify(file)+'\n');
console.log(output.pathname, Object.fromEntries(Object.entries(file.weights).map(([k,v]) => [k,count(v)])), 'numeric entries',count(file.weights));
