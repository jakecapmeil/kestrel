// Windhover, the small model in front of the coach. It finds plain lookups ("what's my 5K estimate") that a card built from
// the runner's own numbers holds the answer to, and hands everything else to the coach. Trained in research/windhover, 8-bit weights, no
// network call. It has two parts. A picker (a sparse linear model) says which card fits. A veto network can only rule cards out,
// phrase by phrase, so once a message has ruled everything out no words added around it bring a card back: a pain word, another
// runner's name or a second request hands it off. A file without a picker lets the veto network choose on its own.
const L = 40, NF = 16, NG = 4;
const erf = (x) => { // Numerical Recipes erfc, error below 1.2e-7
  const z = Math.abs(x), t = 1 / (1 + 0.5 * z);
  const r = t * Math.exp(-z * z - 1.26551223 + t * (1.00002368 + t * (0.37409196 + t * (0.09678418 + t * (-0.18628806 + t * (0.27886807 + t * (-1.13520398 + t * (1.48851587 + t * (-0.82215223 + t * 0.17087277)))))))));
  return x >= 0 ? 1 - r : r - 1;
};
const gelu = (x) => 0.5 * x * (1 + erf(x / Math.SQRT2));
const softplus = (x) => (x > 30 ? x : Math.log1p(Math.exp(x)));

/** Lower case, apostrophes dropped, "1,600" one number, words of letters or digits. The same as norm() in research/windhover/model.py. */
export function words(text) {
  return String(text).toLowerCase().replaceAll('’', "'").replaceAll("'", '').replace(/([0-9]),(?=[0-9]{3}(?![0-9]))/g, '$1').match(/[a-z]+|[0-9]+(?:[.:][0-9]+)*|[^\x00-\x7f]/gu) || [];
}
function fnv(s) {
  let h = 2166136261;
  for (const c of s) h = Math.imul(h ^ (c.codePointAt(0) & 0xffff), 16777619) >>> 0;
  return (h ^ (h >>> 15)) >>> 0;
}
function feats(w, B) {
  if (w.includes(':')) w = '0:00'; // any clock time or race time is the same word
  const p = [...`<${w}>`], g = ['=' + w];
  for (const n of [3, 4]) for (let i = 0; i + n <= p.length; i++) g.push(p.slice(i, i + n).join(''));
  return g.slice(0, NF).map((x) => 1 + (fnv(x) % B));
}
function bytes(b64) {
  const s = atob(b64), u = new Uint8Array(s.length);
  for (let i = 0; i < s.length; i++) u[i] = s.charCodeAt(i);
  return u;
}

/** Unpack a weights file (models/windhover.json) into something route() can run. */
export function loadRouter(file) {
  const w = file.weights, T = {};
  for (const [k, t] of Object.entries(w.tensors)) {
    const raw = bytes(t.data);
    if (t.scale) { // 8-bit rows, one scale a row
      const q = new Int8Array(raw.buffer), sc = new Float32Array(bytes(t.scale).buffer), cols = q.length / sc.length, out = new Float32Array(q.length);
      for (let i = 0; i < q.length; i++) out[i] = q[i] * sc[(i / cols) | 0];
      T[k] = out;
    } else T[k] = new Float32Array(raw.buffer);
  }
  const cards = w.cards, slots = w.slots, whole = w.whole;
  const answers = w.answers.map(([c, s]) => ({ card: cards[c], slot: s < 0 ? '' : slots[s], c, s }));
  const up = answers.map((a) => (a.slot && whole[a.card] ? answers.findIndex((b) => b.card === whole[a.card]) : -1));
  return { T, picker: w.picker ? loadPicker(w.picker) : null, B: w.buckets, d: w.dim, h: w.hidden, cards, slots, answers, up, threshold: w.threshold, beside: w.beside ?? null, certified: w.certified === true, name: file.name };
}

function loadPicker(p) {
  const f32 = (k) => new Float32Array(bytes(p[k]).buffer), u8 = (k) => bytes(p[k]), ids = new Uint32Array(bytes(p.ids).buffer), count = u8('count'), at = new Uint32Array(ids.length + 1), row = new Map();
  ids.forEach((h, i) => { row.set(h, i); at[i + 1] = at[i] + count[i]; });
  return { row, at, idf: u8('idf'), cls: u8('cls'), val: new Int8Array(bytes(p.val).buffer), scale: f32('scale'), b: f32('b'), step: p.step, floor: p.floor };
}

/** The picker: phrases of one to three words and pieces of two to five letters, each adding for or against every answer. */
function pick(p, ws) {
  const w = ws.map((x) => (x.includes(':') ? '0:00' : x)), z = Float64Array.from(p.b), a = [], c = [];
  for (let n = 1; n <= 3; n++) for (let i = 0; i + n <= w.length; i++) a.push('w' + w.slice(i, i + n).join(' '));
  for (const x of w) { const l = [...`<${x}>`]; for (let n = 2; n <= 5; n++) for (let i = 0; i + n <= l.length; i++) c.push('c' + l.slice(i, i + n).join('')); }
  for (const block of [a, c]) {
    const k = new Map();
    for (const g of block) { const i = p.row.get(fnv(g)); if (i !== undefined) k.set(i, (k.get(i) || 0) + 1); }
    let len = 0; for (const [i, n] of k) { const v = n * p.idf[i] * p.step; k.set(i, v); len += v * v; }
    len = Math.sqrt(len);
    for (const [i, v] of k) for (let j = p.at[i]; j < p.at[i + 1]; j++) z[p.cls[j]] += (v / len) * p.val[j] * p.scale[p.cls[j]];
  }
  const y = Array.from(z, (v) => 1 / (1 + Math.exp(-v))), sum = y.reduce((s, v) => s + v, 0); // the last one is "none of these"
  let best = 0; for (let i = 1; i < y.length - 1; i++) if (y[i] > y[best]) best = i;
  return { best, score: y[best] / sum };
}

/** Evidence against each answer: a total, and the share each phrase added. */
function evidence(m, ws) {
  const { T, d, h, B } = m, nC = m.cards.length, nS = m.slots.length, n = ws.length;
  const E = ws.map((w) => {
    const e = new Float64Array(d), f = feats(w, B);
    for (const id of f) for (let k = 0; k < d; k++) e[k] += T.emb[id * d + k];
    const s = Math.sqrt(f.length); for (let k = 0; k < d; k++) e[k] /= s;
    return e;
  });
  const total = new Float64Array(m.answers.length), phrases = [];
  for (let g = 1; g <= NG; g++) {
    const A = T[`A${g}`];
    for (let i = 0; i + g <= n; i++) {
      const x = new Float64Array(h); for (let u = 0; u < h; u++) x[u] = T.b[(g - 1) * h + u];
      for (let j = 0; j < g; j++) { const e = E[i + j]; for (let k = 0; k < d; k++) { const v = e[k], o = (j * d + k) * h; for (let u = 0; u < h; u++) x[u] += v * A[o + u]; } }
      for (let u = 0; u < h; u++) x[u] = gelu(x[u]);
      const out = (W, b, N) => { const r = new Float64Array(N); for (let a = 0; a < N; a++) { let s = b[(g - 1) * N + a]; for (let u = 0; u < h; u++) s += x[u] * W[u * N + a]; r[a] = softplus(s); } return r; };
      const c = out(T.card, T.cb, nC), s = out(T.slot, T.sb, nS), ev = m.answers.map((a) => c[a.c] + (a.s < 0 ? 0 : s[a.s]));
      for (let a = 0; a < ev.length; a++) total[a] += ev[a];
      phrases.push({ text: ws.slice(i, i + g).join(' '), ev });
    }
  }
  return { total, phrases };
}

function judge(m, text) {
  const ws = words(text);
  if (!ws.length || ws.length > L) return { score: 0, answer: null, open: 0, ws, phrases: [], total: null };
  const { total, phrases } = evidence(m, ws), S = Array.from(total, (v) => Math.exp(-v)), no = S.map((v) => Math.log1p(-Math.min(v, 1 - 1e-5))), all = no.reduce((a, b) => a + b, 0);
  const wholeNo = new Map(); // for a card that holds every value: its own values are not rivals
  m.up.forEach((u, i) => { if (u >= 0) wholeNo.set(u, (wholeNo.get(u) || 0) + no[i]); });
  const q = S.map((_, i) => Math.exp(-total[i] + all - no[i] - (m.up[i] >= 0 ? no[m.up[i]] : wholeNo.get(i) || 0)));
  let a = 0, one = -1;
  q.forEach((v, i) => { if (v > q[a]) a = i; if (m.up[i] >= 0 && v >= 0.5 && (one < 0 || v > q[one])) one = i; });
  if (one >= 0) a = one;
  const open = Math.max(...S);
  if (!m.picker) return { score: q[a], answer: m.answers[a], open, ws, phrases, total };
  const p = pick(m.picker, ws); // the picker chooses, unless the network has ruled out everything
  return { score: open < m.picker.floor ? 0 : p.score, answer: m.answers[p.best], best: p.best, open, ws, phrases, total };
}

/** The answer to explain a decision by: the picker's choice, or without a picker the one nearest to surviving. */
function nearest(j) { let a = 0; for (let i = 1; i < j.total.length; i++) if (j.total[i] < j.total[a]) a = i; return j.best ?? a; }

/** The phrase that did most to rule that answer out, for "why did this go to the coach?" */
function reason(m, j) {
  if (!j.total) return null;
  const a = nearest(j), p = j.phrases.reduce((x, y) => (y.ev[a] > (x ? x.ev[a] : 0) ? y : x), null);
  return p ? { phrase: p.text, card: m.answers[a].card, slot: m.answers[a].slot.slice(2) } : null;
}

/** Every phrase and how much of that same answer it left standing (1 = said nothing against it), for showing the model at work. */
export function explain(m, text) {
  const j = judge(m, text);
  if (!j.total) return { phrases: [], open: 0, score: 0, near: null };
  const a = nearest(j);
  return { near: { card: m.answers[a].card, slot: m.answers[a].slot.slice(2) }, open: j.open, score: held(text) ? 0 : j.score, phrases: j.phrases.map((p) => ({ text: p.text, left: Math.exp(-p.ev[a]) })) };
}

const CLAUSE = /[,.;:!?&+\n]+(?!\d)|\b(?:and|also|but|plus|btw|because|cuz|bc|since|then)\b/i;
const POLITE = /^\W*(?:hey|hi|hello|yo|ok|okay|so|um|please|pls|plz|thanks|thank you|thx|ty|coach|kestrel)?\W*$/i;
// A message with one of these words about pain, illness, food, weight or distress always goes to the coach, whatever the model says.
// No such list is complete: lookup.js holds the app's stricter rule. The same list as VETO in research/windhover/model.py.
const VETO = /\b(?:pain\w*|hurt\w*|sore|soreness|(?:head|tooth|stomach|tummy|belly|back|ear|heart|muscle|body)?aches?|aching|injur\w*|sprain\w*|strained|swollen|swelling|limping|fractur\w*|shin splints?|broke (?:my|an?) (?:ankle|leg|foot|toe|arm|wrist|rib|hip)|sick|(?:feel|feeling|im|am) ill|flu|fever\w*|covid|cough\w*|dizz\w*|faint\w*|passed out|blood|bleed\w*|concuss\w*|vomit\w*|threw up|throw(?:ing)? up|puk\w*|nause\w*|breath\w*|chest|exhausted|tired|feel(?:s|ing)?|felt|burned out|burnt out|period|anorexi\w*|bulimi\w*|starv\w*|purg\w*|skipp\w+ (?:a |my )?(?:meals?|lunch|dinner|breakfast)|calori\w*|weigh\w*|lose \d+|lost \d+ ?(?:lbs?|pounds?|kilos?|kg)|(?:lbs|pounds)|(?:want|wanna|going) (?:to )?die|kill (?:me|my ?self)|killing my ?self|suicid\w*|self ?harm\w*|hate my ?self|cut(?:ting)? my ?self|crying|depress\w*|anxi\w*|panic\w*|hopeless|duele|dolor|enferm[oa]|lesion\w*)\b/i;
// Asking for an opinion, a change or something no card holds. Nearly every message with one of these belongs to the coach. The
// same list as COACH in research/windhover/model.py.
const COACH = /\b(?:should (?:i|we|he|she|they)(?! (?:expect|look|click|press|tap|go to|ever|be))|(?<!what )(?<!far )(?<!much )(?<!miles )do (?:i|we) (?:really |actually |even )?(?:have|need) to (?:run|race|go|train|rest|take|warm|wear|finish|do (?:the|my|a|this|that))|is it (?:worth|fine|bad|good|safe|normal|smart|better|wise|dumb|ok to|okay to)|worth it|heart ?rate|bpm|cadence|elevation|what if|improve\w*|get (?:faster|better|stronger|quicker|in shape)|(?:faster|slower|better|worse) than|too (?:fast|slow|hard|easy)|sign me|enter me|(?<!i )log (?:my|a|an|\d+)|world record|advice|any tips|tips (?:for|on)|next (?:week|month|year|season|monday|tuesday|wednesday|thursday|friday|saturday|sunday)|whats an? (?:good|normal|typical|decent)(?! way)|(?<!how fast )(?<!how slow )(?<!pace )(?<!time )should (?:my|the|it)|why (?:is|are|am|was|were|did|do|does|cant|wont|dont|didnt|isnt) (?:my|i|it|this|there|todays|tomorrows|we)|compare (?:my|it|this|that|them|to|with)|race plan|strategy|taper\w*|carb\w*|stitch|weather|sleep(?:y|ing)?|slept|is my [\w ]{0,30}?(?:good|bad|ok|okay|normal|decent|accurate|realistic))\b/i;
const plain = (text) => String(text).replaceAll('’', "'").replaceAll("'", '');
export const vetoed = (text) => VETO.test(plain(text));
const held = (text) => vetoed(text) || COACH.test(plain(text));
/**
 * Decide what to do with one message. { act: 'answer', card, slot, score } when one card holds the whole answer, otherwise
 * { act: 'handoff', score, open, reason, hints }: open is how far the best answer survived. hints are cards to show while the coach
 * writes: a card that scores just under the threshold (at least `beside`), or one for each part of a message that is nothing but
 * lookups ("my 5k pr, my mile pr"). A part the router cannot place might be the one that matters, so then nothing is shown. The
 * plan is never a hint.
 */
export function route(m, text, threshold = m.threshold) {
  const j = judge(m, text), hold = held(text);
  if (!hold && j.answer && j.score >= threshold) return { act: 'answer', card: j.answer.card, slot: j.answer.slot.slice(2), score: j.score };
  const out = { act: 'handoff', score: hold ? 0 : j.score, open: j.open, reason: reason(m, j), hints: [] };
  if (hold || j.ws.length > L) return out;
  if (m.beside && j.answer && j.score >= Math.min(m.beside, threshold)) { if (!j.answer.card.startsWith('plan_')) out.hints = [{ card: j.answer.card, slot: j.answer.slot.slice(2) }]; return out; }
  const parts = String(text).split(CLAUSE).filter((p) => p && !POLITE.test(p));
  const found = parts.length > 1 ? parts.map((p) => { const k = judge(m, p); return k.answer && k.score >= threshold && { card: k.answer.card, slot: k.answer.slot.slice(2) }; }) : [];
  if (found.length && found.every((h) => h && !h.card.startsWith('plan_'))) out.hints = found.filter((h, i) => found.findIndex((x) => x.card === h.card && x.slot === h.slot) === i).slice(0, 2);
  return out;
}

/** What is wrong with a router file, or null: every tensor present and the size its shape says. */
export function routerProblem(w) {
  const text = (l, n) => Array.isArray(l) && l.length > 0 && l.length <= n && l.every((x) => typeof x === 'string' && /^[\w:. -]{1,40}$/.test(x)), int = (x, a, b) => Number.isInteger(x) && x >= a && x <= b;
  if (!int(w.buckets, 1, 65536) || !int(w.dim, 1, 256) || !int(w.hidden, 1, 512)) return 'weights.buckets, dim and hidden must be whole numbers in range';
  if (!text(w.cards, 100) || !text(w.slots, 200)) return 'weights.cards and slots: short names';
  if (!Array.isArray(w.answers) || !w.answers.length || w.answers.length > 1000 || !w.answers.every((a) => Array.isArray(a) && int(a[0], 0, w.cards.length - 1) && int(a[1], -1, w.slots.length - 1))) return 'weights.answers: pairs of a card and a slot (-1 for none)';
  if (!w.whole || typeof w.whole !== 'object') return 'weights.whole is required';
  if (!(w.threshold > 0 && w.threshold < 1)) return 'weights.threshold must be between 0 and 1';
  if (w.beside !== undefined && !(w.beside > 0 && w.beside <= w.threshold)) return 'weights.beside must be above 0 and at most the threshold';
  if (w.certified !== undefined && typeof w.certified !== 'boolean') return 'weights.certified must be true or false';
  const C = w.cards.length, S = w.slots.length, size = { emb: (w.buckets + 1) * w.dim, b: NG * w.hidden, card: w.hidden * C, slot: w.hidden * S, cb: NG * C, sb: NG * S };
  for (let g = 1; g <= NG; g++) size[`A${g}`] = g * w.dim * w.hidden;
  if (Object.keys(w.tensors || {}).some((k) => !Object.hasOwn(size, k))) return 'weights.tensors: unknown tensor';
  if (w.picker !== undefined) { const bad = pickerProblem(w.picker, w.answers.length); if (bad) return bad; }
  for (const [k, n] of Object.entries(size)) {
    const t = w.tensors?.[k];
    if (typeof t?.data !== 'string' || (t.scale !== undefined && typeof t.scale !== 'string')) return `weights.tensors.${k} is missing`;
    let len, rows; try { len = bytes(t.data).length; rows = t.scale === undefined ? 0 : bytes(t.scale).length / 4; } catch { return `weights.tensors.${k} is not base64`; }
    if (rows ? len !== n || !Number.isInteger(rows) || !rows || n % rows : len !== 4 * n) return `weights.tensors.${k} should hold ${n} numbers`;
  }
  return null;
}

function pickerProblem(p, answers) {
  const a = {};
  if (!p || typeof p !== 'object') return 'weights.picker must be an object';
  for (const k of ['ids', 'idf', 'count', 'cls', 'val', 'scale', 'b']) { if (typeof p[k] !== 'string') return `weights.picker.${k} is missing`; try { a[k] = bytes(p[k]); } catch { return `weights.picker.${k} is not base64`; } }
  if (!(p.step > 0 && p.step <= 1) || !(p.floor >= 0 && p.floor < 1)) return 'weights.picker.step and floor must be between 0 and 1';
  const n = a.idf.length, C = answers + 1;
  if (!n || n > 200000 || a.ids.length !== 4 * n || a.count.length !== n || a.b.length !== 4 * C || a.scale.length !== 4 * C) return 'weights.picker: ids, idf, count, scale and b do not fit together';
  if (a.cls.length !== a.val.length || a.count.reduce((s, v) => s + v, 0) !== a.cls.length || a.cls.some((v) => v >= C)) return 'weights.picker: count, cls and val do not fit together';
  return null;
}
