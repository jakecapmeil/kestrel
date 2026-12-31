// What may be published to Hugging Face: a model that is its publisher's own work. Kestrel's models never are, and neither is a
// copy or fork that still carries their weights, or someone else's.
import { BUILTIN } from './models.js';

const stable = (x) => (Array.isArray(x) ? `[${x.map(stable).join(',')}]` : x && typeof x === 'object'
  ? `{${Object.keys(x).sort().map((k) => `${JSON.stringify(k)}:${stable(x[k])}`).join(',')}}` : JSON.stringify(x));
// The weights as a whole, and every block of them big enough to be a trained part (an encoder, a set of trees).
function parts(weights) {
  const out = [stable(weights)];
  for (const v of Object.values(weights || {})) {
    if (!v || typeof v !== 'object') continue;
    const s = stable(v);
    if (s.length > 600) out.push(s);
  }
  return out;
}
let kestrel = null;
const kestrelParts = () => (kestrel ||= new Set(BUILTIN.flatMap((m) => parts(m.weights))));

/** Why `model` may not be pushed to Hugging Face by this person, or null. others: weights of other people's models. */
export function huggingfaceProblem(model, personId, others = []) {
  if (model.builtin) return 'Kestrel\'s own models are not published to Hugging Face.';
  if (model.owner_id !== personId) return 'You can only publish your own models to Hugging Face.';
  const mine = parts(model.weights);
  if (mine.some((p) => kestrelParts().has(p))) return 'This model still carries Kestrel\'s weights. Train your own before publishing it to Hugging Face.';
  const theirs = new Set(others.flatMap(parts));
  if (mine.some((p) => theirs.has(p))) return 'These weights are another person\'s model. You can only publish your own work to Hugging Face.';
  return null;
}
