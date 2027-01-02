// Read one athlete as JSON on stdin. This research command needs no server.
import { readFileSync } from 'node:fs';
import { fitOne } from '../../src/one.js';
import model from '../../models/kestrel-lift-1.0.json' with { type:'json' };
import { describe } from '../../src/curve.js';

const { races, runs, sex, ageGroup, distances = [800,1609.344,5000,10000,21097.5,42195], surface = 'road' } = JSON.parse(readFileSync(0,'utf8'));
const male = sex === 'm' ? 1 : sex === 'f' ? 0 : undefined;
const fit = fitOne(model.weights,{ races, runs, male, ageGroup });
const result = { model:model.name, version:model.version, used:fit?.used, forecasts:[] };
if (!fit) result.note = 'No usable prior result or insufficient training history.';
else {
  if (fit.z) {
    const {cs, vmax, dprime, e} = describe(fit.z,fit.P);
    result.curve = { cs_mps:cs, vmax_mps:vmax, dprime_m:dprime, fade_mps:e };
  }
  result.forecasts = distances.map((m) => ({ m, surface, prediction:fit.predict(m,surface) }));
  result.note = model.description;
}
console.log(JSON.stringify(result,null,2));
