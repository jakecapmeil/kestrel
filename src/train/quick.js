// Instant answers: Windhover (windhover.js) reads one chat message and either shows a card with the runner's own numbers
// (cards.js) or hands the message to the coach. Off unless the runner turns it on. The message is not stored or logged.
import WINDHOVER from '../../models/windhover.json' with { type: 'json' };
import { loadRouter, route } from './windhover.js';
import { buildCard } from './cards.js';

let router = null;

/** What the router says about one message, before any of the runner's data is read. */
export function quickRoute(text, history = []) {
  // A reply to something the coach asked ("which race?" "5k") means what that question makes it mean: the coach's to read.
  const last = [...history].reverse().find((t) => t?.role === 'kai');
  if (last && /\?["')\s]*$/.test(String(last.text || ''))) return { act: 'handoff', hints: [] };
  router ??= loadRouter(WINDHOVER);
  return route(router, text);
}

/** { card } when it answers the message, otherwise { hints }: cards to show while the coach writes. ctx is the coach's own context. */
export function quickCards(r, ctx) {
  if (r.act === 'answer') {
    const card = buildCard(r.card, r.slot, ctx);
    return card ? { card, hints: [] } : { hints: [] };
  }
  return { hints: (r.hints || []).map((h) => buildCard(h.card, h.slot, ctx)).filter(Boolean) };
}
