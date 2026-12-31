// Export only the fixed encoders' states, labels and baseline errors, locally.
import { createReadStream, writeFileSync } from 'node:fs';
import { createInterface } from 'node:readline';
import { encodeOne } from '../../src/one.js';
import { logTime } from '../../src/curve.js';
import { BUILTIN, marathonPredict, marathonAny, predictEvent } from '../../src/models.js';

const byKind = (kind) => BUILTIN.find((m) => m.kind === kind).weights;
const weights = { race: byKind('speed-curve'), load: byKind('load-curve') };
const day = (ago) => new Date(Date.UTC(2026,10,30-ago)).toISOString().slice(0,10);
const secs = (z,m) => logTime(Math.log(m),z)[0];
const dir = process.argv[2];
const names = process.argv.slice(3);
for (const file of names) {
  const rows = [];
  for await (const line of createInterface({input:createReadStream(dir+'/'+file+'.jsonl')})) {
    const { m,sec,id,group,fold,gap,surf,races,runs,male } = JSON.parse(line);
    const versions = { all:runs };
    if (group === 'pilot') {
      const anchor = Math.min(...races.map((q) => q.days));
      const eq = (r) => Math.log(r.sec) - 1.06 * Math.log(r.m);
      const limit = Math.min(...races.map(eq)) + Math.log(1.01);
      versions.prior = runs.filter((q) => q.days >= anchor);
      versions.screened = runs.filter((q) => q.days >= anchor || (eq(q) > limit && (!q.best || eq(q.best)>limit)));
      versions.races = [];
    }
    for (const [variant,log] of Object.entries(versions)) {
      const input = encodeOne(weights,{ races, runs:log, male });
      const row = {id,group,fold,gap,m,sec,variant};
      if (input) {
        const {features,z,gate,shift,base,load} = input;
        const ref = base.predict ? base.predict(m,surf) : base;
        const offset = base.predict ? Math.log(base.predict(5000,surf).sec) - secs(z,5000) : shift;
        Object.assign(row,{features,z,gate,offset,raw:ref.sec,lo:ref.lo,hi:ref.hi,load:load?.sec});
        // The held-out row was removed by the data builder. Keep earlier performances at that distance.
        if (races.length && variant === 'all') {
          row.lite = predictEvent(BUILTIN.find((q) => q.kind === 'lite-trees'), races,
            {key:'held-out',m,surf}, male ? 'm':'f')?.sec;
        }
      }
      if (group === 'major') {
        const days = runs.map((r) => ({date:day(r.days),miles:r.m/1609.344,minutes:r.sec/60}));
        row.old = marathonPredict(byKind('marathon-trees'),days,day(0))?.sec;
        row.app = marathonAny(BUILTIN.find((m) => m.kind === 'load-curve'),days,day(0),male ? 'm':'f')?.sec;
      }
      rows.push(row);
    }
  }
  writeFileSync(dir+'/'+file+'.states',JSON.stringify(rows));
  console.log(file,rows.length,'unanswered',rows.filter((x)=>!x.raw).length);
}
