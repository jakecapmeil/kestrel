// Every row of a split through the app's own code.   node app.mjs <v3 dir> <split> <tag>  writes <split>.<tag>.app.json (ln seconds: fit, middle, 10%, 90%)
import { readFileSync, writeFileSync } from 'node:fs';
import { fitRaces } from '../../../src/racefit.js';
const [, , dir, split, tag] = process.argv, w = JSON.parse(readFileSync(`${dir}/${tag}.weights.json`)), S = ['xc', 'track', 'indoor', 'road', 'steeple'];
writeFileSync(`${dir}/${split}.${tag}.app.json`, JSON.stringify(JSON.parse(readFileSync(`${dir}/${split}.rows.json`)).map((r) => { const p = fitRaces(w, r.h.map(([m, sec, k, days]) => ({ m, sec, surf: S[k], days })), r.male).predict(r.m, S[r.surf]); return [p.fit, p.sec, p.lo, p.hi].map(Math.log); })));
