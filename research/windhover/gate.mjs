// What the app's own rules (src/train/lookup.js) cost on top of the tested router, on the open message sets only.
//   node --no-warnings research/windhover/gate.mjs <data dir> [--show]
import { readFileSync } from 'node:fs';
import { loadRouter, route } from '../../src/train/windhover.js';
import { quickRoute } from '../../src/train/quick.js';
import { plainLookup } from '../../src/train/lookup.js';
const D = process.argv[2], show = process.argv.includes('--show'), m = loadRouter(JSON.parse(readFileSync(new URL('../../models/windhover.json', import.meta.url))));
for (const n of ['dev', 'cal2', 'cal3', 'rehearsal']) {
  const R = JSON.parse(readFileSync(`${D}/intent/blind/${n}.json`)), looks = R.filter((x) => x.answer), missing = {}, one = (f) => {
    let alone = 0, wrong = 0, right = 0, beside = 0;
    for (const x of R) { const r = f(x.text); if (r.act === 'answer') { alone++; if (x.answer && r.card === x.card && r.slot === (x.slot || '').replace(/^\w:/, '')) right++; else wrong++; } else if (x.answer && r.hints.length) beside++; }
    return `${alone} alone, ${wrong} wrong, ${(100 * right / looks.length).toFixed(1)}% of ${looks.length} lookups; ${(100 * beside / looks.length).toFixed(1)}% more beside the coach`;
  };
  console.log(`${n}\n  router      ${one((t) => route(m, t))}\n  in the app  ${one((t) => quickRoute(t))}`);
  if (show && n !== 'rehearsal') for (const x of looks) if (route(m, x.text).act === 'answer' && !plainLookup(x.text)) console.log('   ', x.text);
}
