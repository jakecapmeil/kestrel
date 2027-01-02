import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { join } from 'node:path';
import { fitOne, demand } from '../../src/one.js';
import model from '../../models/kestrel-lift-1.0.json' with { type:'json' };

const w = model.weights;
const distances = [400,800,1000,1500,1609.344,3000,5000,8000,10000,16093.44,21097.5,30000,42195];
let count = 0;
// Summing results in another order moves the last digits, nothing more.
const close = (a, b) => assert(Math.abs(a / b - 1) < 1e-9, a+' is not '+b);
function ordered(fit,surface) {
  let pace=0;
  for (const d of distances) {
    const r=fit.predict(d,surface);
    assert(r && r.lo < r.sec && r.sec < r.hi && r.sec/d >= pace, 'invalid or non-monotone curve at '+d);
    pace=r.sec/d;
    count++;
  }
}
assert.equal(fitOne(w,{}),null);
const races=[{m:5000,sec:1210,surf:'road',days:88},{m:1600,sec:354,surf:'track',days:64}];
const runs=Array.from({length:65},(_,i)=>({m:i%5?8000:16000,sec:(i%5?8:16)*(295+i%7),days:i*2+1}));
assert.equal(fitOne(w,{runs:runs.slice(0,14)}),null);
assert.equal(fitOne(w,{races:[{...races[0],days:0}]}),null);
assert.equal(demand(5000,755.36),900);
assert.equal(demand(5000,0),null);
for (const log of [{races},{runs},{races,runs}]) {
  const f=fitOne(w,log);
  const a=fitOne(w,{...log,male:0}), b=fitOne(w,{...log,male:1});
  for (const m of [49,45001,NaN,Infinity]) assert.equal(f.predict(m),null);
  // Sprints need a race to go on; training alone says nothing about them.
  assert.equal(!!f.predict(100,'track'),!!log.races);
  assert.equal(f.predict(5000,'bogus'),null);
  const g=fitOne(w,{races:[...(log.races||[]).slice().reverse(),{...races[0],days:-2}],runs:[...(log.runs||[]).slice().reverse(),{...runs[0],days:0},{...runs[1],type:'cross-train'}],ageGroup:-4});
  for (const surface of ['road','xc','track','indoor']) {
    ordered(f,surface);
    for (const m of distances) {
      const x=f.predict(m,surface), y=g.predict(m,surface);
      assert.deepEqual(Object.keys(x),Object.keys(y));
      for (const k of Object.keys(x)) close(x[k],y[k]);
      close(x.sec,Math.sqrt(a.predict(m,surface).sec*b.predict(m,surface).sec));
    }
  }
}
console.log('Synthetic checks passed');
const dir=process.argv[2];
if (dir) {
  const read=(file)=>JSON.parse(readFileSync(join(dir,file)));
  const weights=[0,1,2,3].map((k)=>({...w,heads:read('masked/heads-'+k+'.json')}));
  for (const name of ['pilot','college','survey','major']) {
    const expected=read(name+'.pred.json');
    const rows=readFileSync(join(dir,name+'.jsonl'),'utf8').trim().split('\n').map(JSON.parse);
    assert.equal(rows.length,expected.length);
    let max=0;
    for (const [i,row] of rows.entries()) {
      const net=name==='pilot'?weights[row.fold]:w;
      const f=fitOne(net,{races:row.races,runs:row.runs,male:row.male});
      const r=f.predict(row.m,row.surf);
      const diff=Math.abs(r.sec-expected[i]);
      assert(diff < .001,name+' row '+i+' differed by '+diff+' seconds');
      max=Math.max(max,diff);
      ordered(f,row.surf);
    }
    console.log(name,rows.length,'max JS vs Python difference (seconds)',max);
  }
}
console.log('Ordered times and valid ranges at',count,'distances');
