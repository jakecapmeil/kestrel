// Windhover, the small model in front of the coach. It answers plain lookups ("what's my 5K estimate") with a card built
// from the runner's own numbers and hands everything else to the coach. Trained in research/windhover, about 0.3 million
// 8-bit weights, no network call. Every phrase of one to four words can only rule answers out, so words added around a
// message can never bring a ruled-out answer back: a pain word, another runner's name or a second request hands it off.
const L = 40, NF = 16, NG = 4;
const erf = (x) => { // Numerical Recipes erfc, error below 1.2e-7
  const z = Math.abs(x), t = 1 / (1 + 0.5 * z);
  const r = t * Math.exp(-z * z - 1.26551223 + t * (1.00002368 + t * (0.37409196 + t * (0.09678418 + t * (-0.18628806 + t * (0.27886807 + t * (-1.13520398 + t * (1.48851587 + t * (-0.82215223 + t * 0.17087277)))))))));
  return x >= 0 ? 1 - r : r - 1;
};
const gelu = (x) => 0.5 * x * (1 + erf(x / Math.SQRT2));
const softplus = (x) => (x > 30 ? x : Math.log1p(Math.exp(x)));

/** Lower case, apostrophes dropped, words of letters or digits. The same as norm() in research/windhover/model.py. */
export function words(text) {
  return String(text).toLowerCase().replaceAll('’', "'").replaceAll("'", '').match(/[a-z]+|[0-9]+(?:[.:][0-9]+)*|[^\x00-\x7f]/gu) || [];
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
  return { T, B: w.buckets, d: w.dim, h: w.hidden, cards, slots, answers, up, threshold: w.threshold, name: file.name };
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
  return { score: q[a], answer: m.answers[a], open: Math.max(...S), ws, phrases, total };
}

/** The phrase that did most to rule out the answer nearest to surviving, for "why did this go to the coach?" */
function reason(m, j) {
  if (!j.total) return null;
  let a = 0; for (let i = 1; i < j.total.length; i++) if (j.total[i] < j.total[a]) a = i;
  const p = j.phrases.reduce((x, y) => (y.ev[a] > (x ? x.ev[a] : 0) ? y : x), null);
  return p ? { phrase: p.text, card: m.answers[a].card, slot: m.answers[a].slot.slice(2) } : null;
}

const CLAUSE = /[,.;:!?&+\n]+(?!\d)|\b(?:and|also|but|plus|btw|because|cuz|bc|since|then)\b/i;
// Next to a pain or an illness, a pace or a race time would read as a go-ahead too: no hints at all.
const UNWELL = /\b(pain|hurt|sore|ache|aching|injur|sprain|strain|swollen|swell|limp|stress fracture|shin splint|sick|ill\b|flu\b|fever|covid|cough|dizzy|faint|chest|breath|vomit|throw(ing)? up|nause|exhaust|bleed|concuss|period\b|eating|starv|purg)/i;
/**
 * Decide what to do with one message. { act: 'answer', card, slot, score } when one card holds the whole answer, otherwise
 * { act: 'handoff', score, open, reason, hints }: open is how far the best answer survived, hints are cards that answer a part of the message, to show while the coach
 * writes. The plan is never one.
 */
export function route(m, text, threshold = m.threshold) {
  const j = judge(m, text);
  if (j.answer && j.score >= threshold) return { act: 'answer', card: j.answer.card, slot: j.answer.slot.slice(2), score: j.score };
  const hints = [], parts = String(text).split(CLAUSE).filter((p) => p && p.trim());
  if (parts.length > 1 && j.ws.length <= L && !UNWELL.test(text)) for (const p of parts) {
    const k = judge(m, p);
    if (k.answer && k.score >= threshold && !/^plan_/.test(k.answer.card) && !hints.some((x) => x.card === k.answer.card && x.slot === k.answer.slot.slice(2))) hints.push({ card: k.answer.card, slot: k.answer.slot.slice(2) });
  }
  return { act: 'handoff', score: j.score, open: j.open, reason: reason(m, j), hints: hints.slice(0, 2) };
}

/** What is wrong with a router file, or null: every tensor present and the size its shape says. */
export function routerProblem(w) {
  const text = (l, n) => Array.isArray(l) && l.length > 0 && l.length <= n && l.every((x) => typeof x === 'string' && /^[\w:. -]{1,40}$/.test(x)), int = (x, a, b) => Number.isInteger(x) && x >= a && x <= b;
  if (!int(w.buckets, 1, 65536) || !int(w.dim, 1, 256) || !int(w.hidden, 1, 512)) return 'weights.buckets, dim and hidden must be whole numbers in range';
  if (!text(w.cards, 100) || !text(w.slots, 200)) return 'weights.cards and slots: short names';
  if (!Array.isArray(w.answers) || !w.answers.length || w.answers.length > 1000 || !w.answers.every((a) => Array.isArray(a) && int(a[0], 0, w.cards.length - 1) && int(a[1], -1, w.slots.length - 1))) return 'weights.answers: pairs of a card and a slot (-1 for none)';
  if (!w.whole || typeof w.whole !== 'object') return 'weights.whole is required';
  if (!(w.threshold > 0 && w.threshold < 1)) return 'weights.threshold must be between 0 and 1';
  const C = w.cards.length, S = w.slots.length, size = { emb: (w.buckets + 1) * w.dim, b: NG * w.hidden, card: w.hidden * C, slot: w.hidden * S, cb: NG * C, sb: NG * S };
  for (let g = 1; g <= NG; g++) size[`A${g}`] = g * w.dim * w.hidden;
  for (const [k, n] of Object.entries(size)) {
    const t = w.tensors?.[k];
    if (typeof t?.data !== 'string' || (t.scale !== undefined && typeof t.scale !== 'string')) return `weights.tensors.${k} is missing`;
    let len, rows; try { len = bytes(t.data).length; rows = t.scale === undefined ? 0 : bytes(t.scale).length / 4; } catch { return `weights.tensors.${k} is not base64`; }
    if (rows ? len !== n || !Number.isInteger(rows) || !rows || n % rows : len !== 4 * n) return `weights.tensors.${k} should hold ${n} numbers`;
  }
  return null;
}
