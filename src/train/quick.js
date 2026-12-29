// Quick cards: Windhover (windhover.js) reads one chat message and either answers it with a card of the runner's own numbers
// (cards.js), hands it to the coach, or shows a card while the coach writes, under the rules in lookup.js. Off unless the runner turns it
// on. The message is not stored or logged. Only a router whose weights file says `certified: true` may answer in the coach's place.
import WINDHOVER from '../../models/windhover.json' with { type: 'json' };
import { loadRouter } from './windhover.js';
import { decide } from './lookup.js';
import { buildCard } from './cards.js';

let router = null;

/** What to do with one message (decide() in lookup.js), with the built-in router unless another is given. */
export const quickRoute = (text, history = [], model = null) => decide(model || (router ??= loadRouter(WINDHOVER)), text, history);

/** { card } when it answers the message, otherwise { hints }: cards to show while the coach writes. ctx is the coach's own context. */
export function quickCards(r, ctx) {
  if (r.act === 'answer') {
    const card = buildCard(r.card, r.slot, ctx);
    return card ? { card, hints: [] } : { hints: [] };
  }
  return { hints: (r.hints || []).map((h) => buildCard(h.card, h.slot, ctx)).filter(Boolean) };
}
