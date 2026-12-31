// Package the two fixed encoders and three learned adjustments. No athlete rows.
import { readFileSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import race from '../../models/kestrel-curve.json' with { type: 'json' };
import load from '../../models/kestrel-curve-marathon.json' with { type: 'json' };
const heads = JSON.parse(readFileSync(join(process.argv[2], 'masked', 'heads.json')));
const count = (v) => typeof v === 'number' ? 1 : Object.values(v).reduce((n,x) => n + count(x), 0);
const weights = { race:race.weights, load:load.weights, heads };
const file = {
  kestrel: 1, slug: 'kestrel-one', name: 'Kestrel One', version: 'v2',
  kind: 'unified-curve', task: 'race', license: 'CC-BY-4.0',
  description: 'One front door for every distance from 800 m to the marathon. It reads whatever you have, races, training or both, and answers with what tested best on that: your race curve, your watch log or your training load. Ranges are provisional.',
  trained_on: 'Kestrel Curve v1 (NRCD v2.0.0, Zenodo 20578527) and Curve Marathon v1 (BMClab, Figshare 16620238), with adjustments learned from the Vickers and Vertosick 2016 recreational running survey (design split) and GoldenCheetah OpenData (OSF 6hfpz, development runners). Credit the first three datasets under CC BY 4.0. GoldenCheetah OpenData is CC0. Watch logs are read with Curve Hover v1 (GoldenCheetah OpenData, CC0).',
  weights,
};
const output = new URL('../../models/kestrel-one.json', import.meta.url);
writeFileSync(output, JSON.stringify(file)+'\n');
console.log(output.pathname, Object.fromEntries(Object.entries(weights).map(([k,v]) => [k,count(v)])), 'numeric entries',count(weights));
