// Which of the runner's own shoes go with a run or a planned day. Shoes live in people.settings.shoes, each with the kinds
// of run it is for (uses: easy, long, workout, race, warmup) and the days it was worn (since, retired).

export const SHOE_USES = ['easy', 'long', 'workout', 'race', 'warmup'];
export const activeOn = (sh, date) => (sh.since || '0000-00-00') <= date && (!sh.retired || date <= sh.retired);
// The first active pair for that kind of run, else the first active pair with no kinds set (worn for anything).
export function pickShoe(shoes, date, use) {
  const on = (shoes || []).filter((sh) => activeOn(sh, date));
  return on.find((sh) => sh.uses?.includes(use)) || on.find((sh) => !sh.uses?.length) || null;
}

// The kinds of run a planned day's type takes, in the order they are worn: a workout or race day starts in the warm-up
// pair.
const DAY_USES = { workout: ['warmup', 'workout'], race: ['warmup', 'race'], 'long run': ['long'], long: ['long'], shakeout: ['warmup'] };

// The shoes to show on a planned day. A team plan's shoe column names the coach's pairs ("Rebel", "1080"), which may not
// be the runner's: the runner's own pairs for that kind of day win, and words in the day's notes ("Shoes: Pegasus +
// Streakfly") win over both. -> a name list ("Pegasus Plus + Streakfly"), or the plan's own text when the runner has none.
export function shoesForDay(type, date, planShoes, notes, own) {
  const t = String(type || '').toLowerCase();
  if (t === 'off') return '';
  if (/\bshoes?\s*:/i.test(notes || '')) return '';
  const uses = DAY_USES[t] || ['easy'];
  const names = [];
  for (const use of uses) {
    const sh = pickShoe(own, date, use) || (use === 'long' || use === 'warmup' ? pickShoe(own, date, 'easy') : null);
    if (sh && !names.includes(sh.name)) names.push(sh.name);
  }
  return names.length ? names.join(' + ') : (planShoes || '');
}
