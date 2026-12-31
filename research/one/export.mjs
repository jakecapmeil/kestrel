// Package the two fixed encoders and three learned adjustments. No athlete rows.
import { readFileSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import race from '../../models/kestrel-curve.json' with { type: 'json' };
import load from '../../models/kestrel-curve-marathon.json' with { type: 'json' };
const heads = JSON.parse(readFileSync(join(process.argv[2], 'masked', 'heads.json')));
const count = (v) => typeof v === 'number' ? 1 : Object.values(v).reduce((n,x) => n + count(x), 0);
const weights = { race:race.weights, load:load.weights, heads };
const file = {
  kestrel: 1, slug: 'kestrel-one', name: 'Kestrel One', version: 'research-1',
  kind: 'unified-curve', task: 'race', license: 'CC-BY-4.0',
  description: 'Experimental. Fit one curve from past races, training or both to estimate times from 800 m through the marathon. With training alone, only marathon estimates have been tested. Ranges are provisional.',
  trained_on: 'Kestrel Curve v1 (NRCD v2.0.0, Zenodo 20578527) and Curve Marathon v1 (BMClab, Figshare 16620238), with adjustments learned from the Vickers and Vertosick 2016 recreational running survey (design split) and GoldenCheetah OpenData (OSF 6hfpz, development runners). Credit the first three datasets under CC BY 4.0. GoldenCheetah OpenData is CC0.',
  weights,
};
const output = new URL('../../models/kestrel-one.json', import.meta.url);
writeFileSync(output, JSON.stringify(file)+'\n');
console.log(output.pathname, Object.fromEntries(Object.entries(weights).map(([k,v]) => [k,count(v)])), 'numeric entries',count(weights));
