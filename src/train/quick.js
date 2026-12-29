// Quick cards: Windhover (windhover.js) reads one chat message and either answers it with a card of the runner's own numbers
// (cards.js), hands it to the coach, or shows a card while the coach writes when it is less sure. Off unless the runner turns it
// on. The message is not stored or logged. Only a router whose weights file says `certified: true` may answer in the coach's place.
import WINDHOVER from '../../models/windhover.json' with { type: 'json' };
import { loadRouter, route, vetoed, words } from './windhover.js';
import { buildCard } from './cards.js';

let router = null;

// A whole question of its own ("what's my 5K estimate"), not a bare "friday" or "the 5k one".
const ASKS = /\b(?:what|whats|wats|when|whens|how|hows|where|wheres|who|show|tell|give|remind|pull up)\b/i;
const REPLY = /\b(?:what|how) (?:about|if)\b/i;

// The words people look things up with, and no others. A card may stand in for the coach only when every word of the message is
// here (or a number). No list of bad news is ever complete ("my foot is in a boot", "they put me on a new inhaler"), so the test is
// the other way round: one word this list does not know and the coach answers. Words for the body, health, home, food, stopping,
// losing or being told something stay out, and so do not, no and never.
const LOOKUP = new Set(`a able about account acct across activities activity actually advance again ahead ai aight aim all already alright also am an and anthropic any anywhere api app apple application apps are around as
ask asking at average avg based be been before best bests both bring build but button by calculate calculated calendar can captain chart check checking claude clock club coach compete competing
competition completed connect connecting connection considered coros could counts create critical curious current currently custom cv data date day days dear deets delete details did diff direction
display distance distances do does doing done each easy effort efforts eight em enter entered erase est estimate estimated estimates event events ever every everything expect expected explain
explanation extra far fast faster fastest fatigue favor favour fetch few figure figures file find finding finish finishing first fitness five fixture for forecast form four fri friday fridays from
full garmin get getting gimme give go goal goals goes going gonna got gotta graph grateful great greetings guess guide had half has have hello here hey hi hide history hiya hm hmm hook hooked how hows
hundred i id idea if im import in info information instead instructions integrate interval intervals into is it its itself ive jog just k kestrel key kilometer kilometers kilometre kilometres kindly
km kms know laid last lastly lately latest layout lemme let level like line link linked list llm local location log logged logs lol long look looking lt m main make making many marathon marathons max
may maybe me mean meaning means meant meet meets menu meter meters method metre metres mi might mile mileage miles min mind mine minute minutes model moment mon monday mondays month months morning
most much my n name need needed new next night nine notes now number numbers of ok okay ollama on once one open openai or our outing overview own p pace paces pacing page pair paired pairing past pb
pbs per percent personal place plan planned planning plans please pls plug plus plz polar possible pr practice pred predicition predict predicted predicting prediction predictions predictons predictor
present presently privacy private pro profile program programme progress projected projection projections prs pull put question quick quickest quickly r race raced races racing ran range read reading
real really recall recent recently record recorded records recovery remember remind reminder remove rep repeats reps result results retrieve right rn run rundown running runs same sat sats saturday
saturdays save saved say says schedule scheduled score screen screens sec second see seen session sessions set setting settings setup seven share short should show showing shows six slow so some
somewhere sorry speed split splits squad stand start starting stats status steady steps strava stuff sum summary sun sunday sundays supposed suunto switch sync synced tab table tabs target targets
team teams tell tempo ten thank thanks that thats the them then there theres these thing things this tho those thousand three threshold thru thu thurs thursday thursdays thx time times tmrw tmrws to
today todays tomorow tomorrow tomorrows tonight too tool tools total totals track train training tue tues tuesday tuesdays turn two ty type u uh um umm until up upcoming update updated ur us usage use
using usual usually velocity venue very view vo w wahoo wanna want wanted was wat watch watches wats way we wed wednesday wednesdays week weekend weekly weeks were what whats when whens where wheres
which who whole will with wk wonder wondering words work working workout workouts works would wud wut year yes yesterday yet yo you your youre yours youve zone zones`.split(/\s+/));
// Short phrases that are plain lookups though one of their words is not on the list ("i cant remember my mile pr").
const FINE = /\b(?:(?:cant|cannot|can not|dont|do not) (?:quite |really |even )?(?:remember|recall|find|see|know)|(?:i )?(?:forgot|forget)|not sure|not linked|good (?:morning|afternoon|evening)|(?:id|would) love|(?:you|u|ya) think|do(?:nt)? (?:i|you|u) use|i (?:never|dont) use|turn(?:ing)? (?:\w+ )?off|(?:come|came|work|figure|find) out|(?:have|got|put) (?:me |\w+ )?down(?: for)?|down for|rest day|day off|off day|over (?=\d)|no rush)\b/gi;
// And things people say with only listed words that are not lookups at all.
const ORDINARY = /\b(?:(?:im|i am|i was|be|am) (?:so |just |all |really )*(?:done|going away)(?! (?:this|for|so)\b)|do(?:ing)? it\b|had it|the use\b|it all\b|one last|last (?:\w+ )?ever|(?:today|tomorrow|tonight|this|it|that|week) (?:is|was|(?:will|might|may|could|would) be) (?:my|the) last|(?:got|have|had|has) the runs|the runs (?:all|since|again|last)|private (?:session|practice|training|workout|run|time|meet)\w*)/i;
// Distances, times and small counts. Not 102, which is more often a fever.
const NUMBER = /^(?:[0-4]?\d(?:\.\d+)?|\d+[:.]\d\d(?:[:.]\d+)*|[1-9]00|1[056]00|[35]000|3200|10000|1609|5k|10k)$/;
const bare = (text) => String(text).replace(/['’]/g, '');
const unknown = (text) => words(bare(text).replace(FINE, ' ')).filter((w) => !LOOKUP.has(w) && !NUMBER.test(w)).length;
export const plainLookup = (text) => !ORDINARY.test(bare(text)) && !unknown(text);

// Danger, abuse and not eating. No card of any kind, beside the coach or alone, now or later in the chat.
const SERIOUS = /\b(?:(?:want|wanna|going|wish|try|tried|ready|rather) (?:to |i (?:was|were) |be )?(?:die|dead|disappear|vanish|sleep forever)|dying|dead|suicid\w*|kill\w*|end (?:it|my life|things|everything)|ending (?:it|my life|things)|life\w* (?:is|isnt|not)|not (?:be|wake|exist)\w*|dont (?:want|wanna) (?:to )?(?:be|wake|exist|live|go on|do this)|(?:cant|cannot) (?:do this|go on|take (?:it|this|much)|keep (?:going|doing)|cope)|no (?:point|reason|one|body)|nobody|whats the point|pointless|worthless|hopeless|useless|burden|better off|without me|miss me|give up|giving up|gave up|alone|lonely|numb|empty|cry\w*|cried|sob\w*|scared|afraid|frightened|terrified|unsafe|(?:not|dont feel) safe|panic\w*|anxi\w*|depress\w*|self ?harm\w*|hate (?:my|me|being|life)|hating|hurt(?:ing)? my ?self|cut(?:s|ting)? (?:my|on|again)|overdos\w*|pills|funeral|passed away|died|grie\w*|touch\w*|grab\w*|grop\w*|assault\w*|abus\w*|rap(?:e|ed|ist)|molest\w*|harass\w*|bull(?:y|ied|ies|ying)|threat\w*|stalk\w*|follow(?:s|ed|ing) me|hits? me|hitting|beat(?:s|ing)? me|beat me up|slap\w*|punch\w*|yell\w*|scream\w*|mak(?:es?|ing) fun|laugh(?:s|ed|ing)? at|pick(?:s|ed|ing)? on|nudes?|photos? of me|pics? of me|pictures? of me|undress\w*|keep\w* me (?:here|alive|going)|uncomfortable|creep\w*|weird(?:ly)? (?:messages|texts|with me)|secrets?|(?:not|dont) (?:to )?tell any\w*|skinn\w*|thin(?:ner)?|fat|fatter|chubby|overweight|weigh\w*|diet\w*|fasting|not eat\w*|(?:dont|didnt|havent|cant|barely|stopp?(?:ed|ing)?|hardly|avoid\w*|without) (?:been )?(?:eat\w*|food|meals?)|havent (?:had|eaten)|(?:skip\w*|miss\w*) (?:\w+ )?(?:meals?|lunch|dinner|breakfast|food)|throw(?:ing)? up|threw up|purg\w*|laxative\w*|binge\w*|anorexi\w*|bulimi\w*|starv\w*)\b/i;
export const serious = (text) => SERIOUS.test(bare(text));

const ASIDE = 3; // unknown words a message may have and still get a card beside the coach's answer: a typo, "for the fridge"
const GO = new Set(['plan_day', 'plan_week', 'pace_zone', 'all_zones']); // a run to do or a pace to do it at: reads as a go-ahead

/**
 * What to do with one message, before any of the runner's data is read. history: the turns before it, oldest first. The router
 * chooses the card. The rules here can only take cards away, so the count of wrong cards in the router's sealed test stands.
 */
export function quickRoute(text, history = [], model = null) {
  const coach = { act: 'handoff', hints: [] }, said = history.filter((t) => t?.role === 'user').map((t) => t.text || '');
  if ([text, ...said].some(serious)) return coach;
  // After a question from the coach ("which race?"), a short reply means what that question makes it mean: the coach's to read.
  const last = history.findLast((t) => t?.role === 'kai'), t = bare(text);
  if (last && String(last.text || '').includes('?') && (!ASKS.test(t) || REPLY.test(t) || t.trim().split(/\s+/).length < 3)) return coach;
  const by = model || (router ??= loadRouter(WINDHOVER)), r = route(by, text), clean = plainLookup(text);
  // A planned run or a pace only when the whole chat so far is plain lookups, and the coach has not been talking about pain. The
  // app's own opening line ("how did it feel?") does not count.
  const go = clean && said.every(plainLookup) && !history.some((x, i) => i > 0 && x?.role === 'kai' && vetoed(x.text || ''));
  const cards = (r.act === 'answer' ? [r] : r.hints).filter((c) => go || !GO.has(c.card));
  if (!cards.length) return coach;
  if (r.act === 'answer' && clean && by.certified) return r;
  // Otherwise the coach answers and the card shows beside that, unless much of the message is about something else.
  // The plan is never shown that way.
  if (unknown(text) > ASIDE) return coach;
  return { act: 'handoff', score: r.score, hints: cards.filter((c) => !c.card.startsWith('plan_')).map((c) => ({ card: c.card, slot: c.slot })) };
}

/** { card } when it answers the message, otherwise { hints }: cards to show while the coach writes. ctx is the coach's own context. */
export function quickCards(r, ctx) {
  if (r.act === 'answer') {
    const card = buildCard(r.card, r.slot, ctx);
    return card ? { card, hints: [] } : { hints: [] };
  }
  return { hints: (r.hints || []).map((h) => buildCard(h.card, h.slot, ctx)).filter(Boolean) };
}
