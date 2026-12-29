"""The plainest forms of every lookup: a behaviour check, not a test of how people write. Each row is (message, card, value)."""
EVENTS = {'400': '400', '800': '800', '1600': '1600', 'mile': '1600', '3200': '3200', '2 mile': '3200', '5k': '5K', '10k': '10K', 'half marathon': 'half', 'marathon': 'marathon'}
ZONES, DAYS = ('easy', 'threshold', 'tempo', 'recovery', '5k'), {'today': 'today', 'tomorrow': 'tomorrow', 'friday': 'fri', 'on saturday': 'sat'}
WHOLE = {'prs': 'all_prs', 'race estimates': 'all_estimates', 'training paces': 'all_zones', 'mileage this week': 'weekly_miles', 'plan this week': 'plan_week', 'next meet': 'next_meet', 'last run': 'last_run', 'vo2max': 'vo2max', 'goals': 'goals', 'fitness and fatigue': 'form'}
ASK = ("what's my {}", 'whats my {}?', 'show me my {}', 'can you tell me my {}', 'my {} please', 'hey coach what is my {}')
PLAIN = [(a.format(f'{k} {n}'), c, f'e:{s}') for a in ASK for k, s in EVENTS.items() for n, c in (('pr', 'pr'), ('pb', 'pr'), ('estimate', 'race_estimate'), ('prediction', 'race_estimate'))]
PLAIN += [(a.format(f'{z} pace'), 'pace_zone', f'z:{z}') for a in ASK for z in ZONES] + [(a.format(k), c, '') for a in ASK for k, c in WHOLE.items()]
PLAIN += [(a.format(k), 'plan_day', f'd:{s}') for k, s in DAYS.items() for a in ('what am i running {}', "what's my run {}", 'whats my workout {}', 'what do i have {}')]
