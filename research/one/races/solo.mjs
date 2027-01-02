// What if the app knows one or two of a runner's PRs and nothing else?   node solo.mjs <v3 dir> 0 .015,365,.5 ...   (each a w.room to try; 0 for none)
import { readFileSync } from 'node:fs'; import { fitRaces } from '../../../src/racefit.js';
const dir=process.argv[2], w=JSON.parse(readFileSync(new URL('../../../models/kestrel-lift-1.0.json', import.meta.url))).weights.races, R=JSON.parse(readFileSync(dir+'/dev.rows.json')),Y=JSON.parse(readFileSync(dir+'/dev.y.json')),S=['xc','track','indoor','road','steeple'];
const med=(a)=>[...a].sort((x,y)=>x-y)[a.length>>1],P=(x)=>(100*x).toFixed(2).padStart(6);
for(const t of process.argv.slice(3)){ const W={...w,room:t==='0'?undefined:t.split(',').map(Number)}, o={};
 R.forEach((r,i)=>{ if(r.h.length<4||r.surf===4||i%2) return; const y=Math.exp(Y[i]);
  const best=new Map(); for(const h of r.h){const k=`${h[0]}|${h[2]===0}|${h[2]===4}`; if(!best.has(k)||h[1]<best.get(k)[1])best.set(k,h);} const all=[...best.values()];
  const pr=all.find(h=>Math.abs(h[0]/r.m-1)<.005&&h[2]!==4&&(h[2]===0)===(r.surf===0));
  const go=(n,hs)=>{const p=fitRaces(W,hs.map(([m,sec,k,days])=>({m,sec,surf:S[k],days,best:true})),r.male).predict(r.m,S[r.surf]),q=(o[n]??={n:0,t:[],a:0,f:0,h:0,pf:[]});q.n++;q.t.push(p.sec/y-1);q.a+=Math.abs(p.sec/y-1);q.f+=y<p.fit;q.h+=y>=p.lo&&y<=p.hi;if(pr&&y<pr[1])q.pf.push(p.fit/y-1)};
  if(pr) go('1 PR, same distance',[pr]); go(pr?'all PRs, same dist known':'all PRs, other dist',all); const x=all.filter(h=>h!==pr).sort((a,b)=>a[3]-b[3]); if(x.length) go('1 PR, other distance',[x[0]]); if(pr&&x.length) go('2 PRs',[pr,x[0]]);
 });
 console.log('room',t); for(const [n,q] of Object.entries(o).sort()) console.log('  '+n.padEnd(26),String(q.n).padStart(5),'err',P(q.a/q.n),'bias',P(med(q.t)),'beat fit',P(q.f/q.n),'holds',P(q.h/q.n),q.pf.length?'fit bias on new PRs '+P(med(q.pf)):'');
}
