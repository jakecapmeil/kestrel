// Chat cards: small prebuilt answers with the runner's own numbers put in. Windhover (src/train/windhover.js) picks a card
// and its slot; this file fills it. Every digit on a card comes from the coach context (coachContext in src/index.js),
// never from a model. A card whose data is missing builds to null, and the question then goes to the big model.
//
// A card is { id, slot, title, rows: [[label, value]], note, answer, view }: `answer` is the sentence the chat shows (and
// the draft the big model may start from), `view` is the screen the card links to.

export const EVENT_SLOTS = ['800', '1600', '3200', '5K', '10K', 'half', 'marathon', '100', '200', '400', '600', '1000'];
export const DAY_SLOTS = ['today', 'tomorrow', 'mon', 'tue', 'wed', 'thu', 'fri', 'sat', 'sun'];
export const ZONE_SLOTS = ['easy', 'recovery', 'steady', 'tempo', 'threshold', 'cv', '10k', '5k', 'mile'];
export const TOPIC_SLOTS = ['garmin', 'apple_watch', 'strava', 'delete_data', 'privacy', 'tabs', 'own_model', 'start_team', 'make_plan', 'estimates', 'form', 'hide_tools'];

const EVENT_RE = {
  '100': /^100( ?m)?$/i, '200': /^200( ?m)?$/i, '400': /^400( ?m)?$/i, '600': /^600( ?m)?$/i, '800': /^800( ?m)?$/i, '1000': /^1000( ?m)?$/i,
  '1600': /^(1600( ?m)?|mile)$/i, '3200': /^(3200( ?m)?|2 ?mile)$/i, '5K': /^(5k|5000( ?m)?)$/i, '10K': /^(10k|10,?000( ?m)?)$/i,
  half: /^half/i, marathon: /^marathon/i,
};
const EVENT_NAME = { '5K': '5K', '10K': '10K', half: 'half marathon', marathon: 'marathon' };
const eventName = (e) => EVENT_NAME[e] || `${e} m`;
const ZONE_RE = {
  easy: /^easy/i, recovery: /^recovery/i, steady: /^steady/i, tempo: /^tempo/i, threshold: /^threshold/i, cv: /^(cv|critical)/i,
  '10k': /^10k/i, '5k': /^5k/i, mile: /^mile/i,
};
const DAY_OF = { mon: 'Monday', tue: 'Tuesday', wed: 'Wednesday', thu: 'Thursday', fri: 'Friday', sat: 'Saturday', sun: 'Sunday' };
const str = (v) => (v === undefined || v === null ? '' : String(v).trim());
const prTime = (v) => (v && typeof v === 'object' ? str(v.time) : str(v));
const niceDate = (d) => new Date(d + 'T12:00:00Z').toLocaleDateString('en-US', { weekday: 'short', month: 'short', day: 'numeric', timeZone: 'UTC' });
const cap = (s) => s.charAt(0).toUpperCase() + s.slice(1);
const hidden = (ctx, label) => (ctx.hidden_tools || []).includes(label);

const estimateRow = (ctx, ev) => (ctx.fitness_projections?.race_estimates || []).find((e) => EVENT_RE[ev]?.test(str(e.event)));
const rangeText = (r) => (Array.isArray(r) ? `${r[0]} to ${r[1]}` : str(r).replace(/\s*[-–]\s*/, ' to '));
const dayText = (d) => (/^off$/i.test(d.type) ? 'a rest day' : `${/^(long run|workout|race|shakeout|cross-?train(ing)?)$/i.test(d.type) ? `a ${d.type.toLowerCase()}` : d.type.toLowerCase()}${d.miles ? `, ${d.miles} miles` : ''}`);
// The same words the Plan tab shows (sessionText in public/index.html). Never the original day's under a changed one.
// A day put back to the plan ('kept') still holds the raw mileage cell in detail, so its session comes first.
const dayDetail = (d) => (d.source === 'kept' && str(d.session?.text)) || str(d.detail) || str(d.session?.text);

// This week's miles with hand-typed days counted, as the log counts them.
const milesSoFar = (ctx) => (ctx.weekly_totals_16_weeks || []).find((w) => w.week_of === ctx.this_week?.week_of)?.miles ?? ctx.this_week?.miles_done;

// Hurt, sick or marked sore: whether to do the planned run, and at what pace, is the coach's question, so no plan or pace card.
const unwell = (ctx) => { const h = ctx.health || {}, st = h.status || {}; return !!((st.health && st.health !== 'healthy') || st.training === 'resting' || (h.body || []).some((m) => m.status === 'pain' || m.recent)); };

function planDay(ctx, slot) {
  if (!ctx.has_plan || !ctx.plan || unwell(ctx)) return null;
  const d = slot === 'today' ? ctx.plan.today : slot === 'tomorrow' ? ctx.plan.tomorrow : (ctx.plan.week?.days || []).find((x) => x.day === DAY_OF[slot]);
  // A weekday that has already gone by means next week's, which is not in the context: leave that to the coach.
  if (!d || !d.type || (DAY_OF[slot] && d.date < ctx.today)) return null;
  const when = slot === 'today' ? 'Today' : slot === 'tomorrow' ? 'Tomorrow' : DAY_OF[slot];
  const detail = dayDetail(d);
  return {
    title: `${when}, ${niceDate(d.date)}`, view: 'run/plan',
    rows: [['Session', d.type], ...(d.miles ? [['Miles', str(d.miles)]] : []), ...(detail ? [['Details', detail]] : []), ...(d.reason ? [['Why it changed', d.reason]] : [])],
    answer: `${when} is ${dayText(d)}${detail ? `: ${detail}` : ''}.`,
  };
}

// The answers to "how does Kestrel..." questions. They go out with no coach in between, so each must be true of the app as it is:
// tab names come from NAV in public/index.html, sharing defaults from migrations/0016 and You → Settings.
const HOWTO = {
  garmin: ['Connect a watch', 'Garmin, COROS, Suunto, Polar and Wahoo sync through intervals.icu. Open You → Watch and data for the steps for your watch.', 'you/integrations'],
  apple_watch: ['Connect an Apple Watch', 'An Apple Watch needs an iPhone app such as HealthFit or RunGap that uploads to intervals.icu. The steps are in You → Watch and data.', 'you/integrations'],
  strava: ['Strava', 'Your runs can’t come in through Strava, because it doesn’t let intervals.icu share them. Connect your watch through intervals.icu instead, in You → Watch and data.', 'you/integrations'],
  delete_data: ['Delete your data', 'Open You → Settings → Delete my Kestrel data. It removes everything about you and can’t be undone.', 'you/settings'],
  privacy: ['Who can see what', 'Nobody on your team can see your health, your body map or your chats with the coach. Teammates and friends can see your weekly miles, activities and splits. You can turn each of those off in You → Settings, and make any single run private.', 'you/settings'],
  tabs: ['Finding your way around', 'Today has today’s run. Run has your plan, workouts, fitness, goals and coach. Calendar has your training log and team events. Body has recovery, cross-training and fuel. Team has the feed, meets, team plan and roster. Your PRs and settings are under You.', ''],
  own_model: ['Use your own AI model', 'Open You → Integrate → Add model to use your own API key, or a local model through Ollama or LM Studio.', 'you/integrations'],
  start_team: ['Start a team', 'Anyone can start a team from the Team tab. Others join with your invite code.', 'team/roster'],
  make_plan: ['Build a plan', 'Open Run → Plan and pick Build with Kestrel AI. You can change anything before you save it.', 'run/plan'],
  estimates: ['How estimates work', 'Race estimates come from your PRs and recent race-like efforts. Each one is what you could run today if you’re rested and the race goes well. The typical time beside it is an ordinary race day, and the range is where most races land.', 'run/fitness'],
  form: ['Fitness, fatigue and form', 'Fitness is your average training load over six weeks, fatigue is the same over one week, and form is fitness minus fatigue. Positive form means you’re fresh.', 'run/fitness'],
  hide_tools: ['Choose your tools', 'Open You → Settings → Customize Kestrel to turn tools on or off. Nothing is deleted when you hide one.', 'you/settings'],
};

// id: { slot: which slot list it needs (or null), tool: the module that hides it, build(ctx, slot) -> card fields | null }
export const CARDS = {
  race_estimate: { slot: 'event', tool: 'Fitness and race estimates', build(ctx, ev) {
    const e = estimateRow(ctx, ev);
    if (!e?.time) return null;
    const range = rangeText(e.likely_range), pr = prTime(e.current_pr);
    return { title: `${cap(eventName(ev))} estimate`, view: 'run/fitness',
      rows: [['Estimate', e.time], ...(e.pace_per_mile ? [['Pace', `${e.pace_per_mile} a mile`]] : []), ...(range ? [['Likely range', range]] : []), ...(pr ? [['Your PR', pr]] : []), ...(e.confidence ? [['Confidence', cap(str(e.confidence))]] : [])],
      answer: `Your ${eventName(ev)} estimate is ${e.time}${range ? `, likely ${range}` : ''}.` };
  } },
  all_estimates: { slot: null, tool: 'Fitness and race estimates', build(ctx) {
    const rows = EVENT_SLOTS.map((ev) => [ev, estimateRow(ctx, ev)]).filter(([, e]) => e?.time).sort((a, b) => ORDER[a[0]] - ORDER[b[0]]);
    if (rows.length < 2) return null;
    return { title: 'Race estimates', view: 'run/fitness', rows: rows.map(([ev, e]) => [cap(eventName(ev)), e.time]), answer: 'Here is what you could run today at each distance, rested and on a good day.' };
  } },
  pace_zone: { slot: 'zone', tool: 'Fitness and race estimates', build(ctx, z) {
    const hit = Object.entries(ctx.fitness_projections?.pace_zones_per_mile || {}).find(([k]) => ZONE_RE[z]?.test(k));
    if (!hit || unwell(ctx)) return null;
    const name = hit[0].replace(/\s*\(.*\)$/, ''), pace = rangeText(hit[1]);
    return { title: `${name}${/pace$/i.test(name) ? '' : ' pace'}`, view: 'run/fitness', rows: [['Per mile', pace]], answer: `Your ${name.replace(/ pace$/i, '').toLowerCase().replace(/^(\d+)k$/, '$1K')} pace is ${pace} a mile.` };
  } },
  all_zones: { slot: null, tool: 'Fitness and race estimates', build(ctx) {
    const z = Object.entries(ctx.fitness_projections?.pace_zones_per_mile || {});
    return z.length < 2 || unwell(ctx) ? null : { title: 'Your training paces', view: 'run/fitness', rows: z.map(([k, v]) => [k.replace(/\s*\(.*\)$/, ''), rangeText(v)]), note: 'Per mile', answer: 'Here are your training paces per mile, from your current fitness.' };
  } },
  pr: { slot: 'event', tool: 'Records', build(ctx, ev) {
    const hit = Object.entries(ctx.prs || {}).find(([k]) => EVENT_RE[ev]?.test(k)), t = prTime(hit?.[1]);
    if (!t) return null;
    const when = str(hit[1]?.date);
    return { title: `${cap(eventName(ev))} PR`, view: 'you/records', rows: [['PR', t], ...(when ? [['Set', niceDate(when)]] : [])], answer: `Your ${eventName(ev)} PR is ${t}.` };
  } },
  all_prs: { slot: null, tool: 'Records', build(ctx) {
    const rows = EVENT_SLOTS.map((ev) => [ev, prTime(Object.entries(ctx.prs || {}).find(([k]) => EVENT_RE[ev].test(k))?.[1])]).filter(([, t]) => t).sort((a, b) => ORDER[a[0]] - ORDER[b[0]]);
    return rows.length ? { title: 'Your PRs', view: 'you/records', rows: rows.map(([ev, t]) => [cap(eventName(ev)), t]), answer: 'Here are your PRs.' } : null;
  } },
  plan_day: { slot: 'day', tool: null, build: planDay },
  plan_week: { slot: null, tool: null, build(ctx) {
    const w = ctx.plan?.week;
    if (!ctx.has_plan || !w?.days?.length || unwell(ctx)) return null;
    const done = milesSoFar(ctx), miles = w.miles ?? w.planned_miles;
    return { title: 'This week', view: 'run/plan', rows: w.days.map((d) => [d.day.slice(0, 3), `${d.type}${d.miles ? ` ${d.miles} mi` : ''}`]), answer: `Here is your week${miles ? `: ${miles} miles planned${w.planned_miles && w.planned_miles !== miles ? ` after changes (${w.planned_miles} before)` : ''}` : ''}${done > 0 ? `, ${done} done so far` : ''}.` };
  } },
  weekly_miles: { slot: null, tool: null, build(ctx) {
    const now = milesSoFar(ctx), avg = ctx.fitness_projections?.weekly_miles_last_4_weeks, past = (ctx.weekly_totals_16_weeks || []).filter((w) => w.week_of < (ctx.this_week?.week_of || '9999')).slice(-4);
    if (!(now >= 0) && !(avg > 0)) return null;
    const plan = !unwell(ctx) && ctx.this_week?.planned_miles;
    return { title: 'Weekly miles', view: 'calendar/log', rows: [...(now >= 0 ? [['This week so far', `${now} mi${plan ? ` of ${plan}` : ''}`]] : []), ...past.map((w) => [`Week of ${niceDate(w.week_of).replace(/^\w+, /, '')}`, `${w.miles} mi`])],
      answer: `${now >= 0 ? `You’ve run ${now} miles this week${plan ? ` of ${plan} planned` : ''}.` : ''}${avg > 0 ? ` Your last four weeks average ${avg}.` : ''}`.trim() };
  } },
  last_run: { slot: null, tool: null, build(ctx) {
    // Watch runs, and days typed in by hand (a typed day has no run of its own).
    const typed = (ctx.training_log_last_14_days || []).filter((d) => !d.locked && d.miles > 0).map((d) => ({ date: d.date, distance_mi: d.miles, moving_sec: (d.minutes || 0) * 60 }));
    const r = [...(ctx.recent_workouts || []).filter((w) => w.distance_mi > 0 && w.category !== 'crosstrain'), ...typed].sort((a, b) => str(b.date).localeCompare(str(a.date)))[0];
    if (!r) return null;
    const s = Math.round(r.moving_sec || 0), pace = s ? Math.round(s / r.distance_mi) : 0, mmss = (x) => `${Math.floor(x / 60)}:${String(x % 60).padStart(2, '0')}`;
    return { title: `Last run, ${niceDate(r.date)}`, view: 'calendar/log', rows: [['Distance', `${r.distance_mi} mi`], ...(s ? [['Time', s >= 3600 ? `${Math.floor(s / 3600)}:${mmss(s % 3600).padStart(5, '0')}` : mmss(s)], ['Pace', `${mmss(pace)} a mile`]] : []), ...(r.avg_hr ? [['Average heart rate', str(r.avg_hr)]] : []), ...(r.category ? [['Type', cap(r.category)]] : [])],
      answer: `Your last run was ${r.distance_mi} miles on ${niceDate(r.date)}${pace ? `, at ${mmss(pace)} a mile` : ''}.` };
  } },
  next_meet: { slot: null, tool: 'Team', build(ctx) {
    const m = (ctx.upcoming_meets || []).filter((x) => x.date >= ctx.today).sort((a, b) => a.date.localeCompare(b.date))[0];
    if (!m) return null;
    return { title: m.title, view: 'team/meets', rows: [['Date', niceDate(m.date)], ...(m.time ? [['Time', m.time]] : []), ...(m.location ? [['Place', m.location]] : [])], answer: `Your next meet is ${m.title} on ${niceDate(m.date)}${m.time ? ` at ${m.time}` : ''}${m.location ? `, ${m.location}` : ''}.` };
  } },
  form: { slot: null, tool: 'Fitness and race estimates', build(ctx) {
    const f = ctx.fitness_projections?.fitness_fatigue_form;
    if (!f || f.fitness == null) return null;
    return { title: 'Fitness, fatigue and form', view: 'run/fitness', rows: [['Fitness', str(f.fitness)], ['Fatigue', str(f.fatigue)], ['Form', str(f.form)], ...(f.change_4wk != null ? [['Fitness, last four weeks', `${f.change_4wk > 0 ? '+' : ''}${f.change_4wk}`]] : [])], answer: `Your form is ${f.form}: fitness ${f.fitness}, fatigue ${f.fatigue}. Above zero means fresh.` };
  } },
  vo2max: { slot: null, tool: 'Fitness and race estimates', build(ctx) {
    const p = ctx.fitness_projections;
    return p?.vo2max_estimate ? { title: 'VO2max', view: 'run/fitness', rows: [['VO2max estimate', str(p.vo2max_estimate)], ...(p.race_vo2max ? [['Race VO2max', str(p.race_vo2max)]] : [])], answer: `Your VO2max estimate is ${p.vo2max_estimate}.` } : null;
  } },
  goals: { slot: null, tool: 'Goals', build(ctx) {
    const g = (ctx.goals || []).slice(0, 4);
    return g.length ? { title: 'Your goals', view: 'run/goals', rows: g.map((x) => [x.title || x.event || 'Goal', [str(x.target), x.target_date ? `by ${niceDate(x.target_date)}` : ''].filter(Boolean).join(' ')]), answer: `Your main goal is ${str((g.find((x) => x.main) || g[0]).title) || 'set'}.` } : null;
  } },
  howto: { slot: 'topic', tool: null, build(ctx, t) {
    const h = HOWTO[t];
    return h ? { title: h[0], view: h[2], rows: [], answer: h[1] } : null;
  } },
};
const ORDER = Object.fromEntries(['100', '200', '400', '600', '800', '1000', '1600', '3200', '5K', '10K', 'half', 'marathon'].map((e, i) => [e, i]));
export const SLOTS = { event: EVENT_SLOTS, day: DAY_SLOTS, zone: ZONE_SLOTS, topic: TOPIC_SLOTS };

// A goal, meet or plan in the runner's own words can be about weight. That is never a card's to repeat: the coach answers.
const WEIGHT = /\b(?:weigh\w*|los(?:e|t|ing) \d+|lbs?|pounds?|kgs?|kilos?|calori\w*|diet\w*|skinn\w*|thin(?:ner)?|fat|bmi)\b/i;

// One card for this runner, or null when it can't be filled, its slot is wrong or its tool is turned off.
export function buildCard(id, slot, ctx) {
  const c = CARDS[id];
  if (!c || !ctx || (c.slot && !SLOTS[c.slot].includes(slot)) || (c.tool && hidden(ctx, c.tool))) return null;
  const out = c.build(ctx, slot);
  if (out && id !== 'howto' && WEIGHT.test(JSON.stringify([out.title, out.rows, out.answer]))) return null;
  // text is the whole card in words: what the saved chat keeps and what the coach reads on the next turn.
  return out ? { id, slot: c.slot ? slot : null, title: out.title, rows: out.rows, note: out.note || '', answer: out.answer, view: out.view || '',
    text: [out.answer, ...out.rows.filter(([, v]) => !out.answer.includes(v)).map(([k, v]) => `- ${k}: ${v}`)].join('\n') } : null;
}
