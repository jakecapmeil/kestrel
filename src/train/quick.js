// Quick cards: Windhover (windhover.js) reads one chat message and picks a card with the runner's own numbers (cards.js), or
// none. Off unless the runner turns it on. The message is not stored or logged. The card stands beside the coach's answer. Only a
// router whose weights file says `certified: true` may answer in the coach's place, and Windhover v1 did not pass that test.
import WINDHOVER from '../../models/windhover.json' with { type: 'json' };
import { loadRouter, route, vetoed } from './windhover.js';
import { buildCard } from './cards.js';

let router = null;

// A whole question of its own ("what's my 5K estimate"), not a bare "friday" or "the 5k one".
const ASKS = /\b(?:what|whats|wats|when|whens|how|hows|where|wheres|who|show|tell|give|remind|pull up)\b/i;

const REPLY = /\b(?:what|how) (?:about|if)\b/i;

/** What the router says about one message, before any of the runner's data is read. history: the turns before it, oldest first. */
export function quickRoute(text, history = []) {
  // After a question from the coach ("which race?"), a short reply means what that question makes it mean: the coach's to read.
  const last = history.findLast((t) => t?.role === 'kai'), plain = String(text).replace(/['’]/g, '');
  if (last && String(last.text || '').includes('?') && (!ASKS.test(plain) || REPLY.test(plain) || plain.trim().split(/\s+/).length < 3)) return { act: 'handoff', hints: [] };
  router ??= loadRouter(WINDHOVER);
  const r = route(router, text);
  // Pain or illness a moment ago: a planned run or a pace to run at would read as a go-ahead. That is the coach's question.
  if (r.act === 'answer' && ['plan_day', 'plan_week', 'pace_zone', 'all_zones'].includes(r.card) && history.some((t) => vetoed(t?.text || ''))) return { act: 'handoff', hints: [] };
  // Not certified: the coach answers every message, and the card shows beside that. The plan is never a hint.
  if (r.act === 'answer' && !router.certified) return { act: 'handoff', score: r.score, hints: r.card.startsWith('plan_') ? [] : [{ card: r.card, slot: r.slot }] };
  return r;
}

/** { card } when it answers the message, otherwise { hints }: cards to show while the coach writes. ctx is the coach's own context. */
export function quickCards(r, ctx) {
  if (r.act === 'answer') {
    const card = buildCard(r.card, r.slot, ctx);
    return card ? { card, hints: [] } : { hints: [] };
  }
  return { hints: (r.hints || []).map((h) => buildCard(h.card, h.slot, ctx)).filter(Boolean) };
}
