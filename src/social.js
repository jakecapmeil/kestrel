// The communal side: the activity feed (a team's, or a runner's friends'), friends, what a runner shares, and the team's
// billboard (pinned links and qualifying times).
//
// What leaves here: summary numbers always (miles, time, pace, heart rate); splits and the day's one-line summary only
// when the runner turned that on (people.share_splits). A run or day marked private never appears in anyone's feed
// but its owner's. Maps, health, goals and coach notes are never in a feed.
import { sessionsOf } from './train/log.js';
import { parseTime } from './events.js';

export class SocialError extends Error {}

const str = (v, max = 500) => String(v ?? '').trim().slice(0, max);
const clockPace = (sec) => `${Math.floor(sec / 60)}:${String(Math.round(sec % 60)).padStart(2, '0')}`;
const FEED_PAGE = 20;
const qs = (n) => Array(n).fill('?').join(',');

// ------------------------------------------------------------------ feed

// Who a feed shows. ?1 is the team id, or the viewer's id for friends; the viewer is always in their own friends feed.
const AUDIENCE = {
  team: 'SELECT person_id FROM team_members WHERE team_id = ?1',
  friends: `SELECT ?1 UNION SELECT CASE WHEN person_id = ?1 THEN friend_id ELSE person_id END FROM friends
            WHERE status = 'accepted' AND (person_id = ?1 OR friend_id = ?1)`,
};

// Activities newest first, one card per athlete per session, back through their history (`before` is the cursor from the
// last page). `scope`: { team: id } or { friends: true }. You always see your own, with a private flag you can flip.
export async function feedActivities(db, scope, me, before) {
  const audience = scope.team ? AUDIENCE.team : AUDIENCE.friends;
  const anchor = scope.team || me.id;
  const cut = /^\d{4}-\d{2}-\d{2}\|[\w-]+$/.test(before || '') ? before.split('|') : null;
  const { results: days } = await db.prepare(
    `SELECT x.date, x.person_id FROM (
       SELECT w.date, w.person_id FROM workouts w WHERE w.hidden = 0 OR w.person_id = ?2
       UNION
       SELECT d.date, d.person_id FROM training_days d WHERE d.manual_miles > 0 AND (d.hidden = 0 OR d.person_id = ?2)
     ) x
     JOIN people p ON p.id = x.person_id
     WHERE x.person_id IN (${audience}) AND (p.share_activities = 1 OR p.id = ?2)
       AND (?3 IS NULL OR x.date < ?3 OR (x.date = ?3 AND x.person_id > ?4))
     ORDER BY x.date DESC, x.person_id ASC LIMIT ?5`
  ).bind(anchor, me.id, cut ? cut[0] : null, cut ? cut[1] : '', FEED_PAGE + 1).all();
  const more = days.length > FEED_PAGE;
  const page = days.slice(0, FEED_PAGE);
  if (!page.length) return { activities: [], next: null };
  const ids = [...new Set(page.map((d) => d.person_id))];
  const dates = [...new Set(page.map((d) => d.date))];
  const [people, runs, dayRows] = await Promise.all([
    db.prepare(`SELECT id, name, color, share_activities, share_splits FROM people WHERE id IN (${qs(ids.length)})`).bind(...ids).all(),
    db.prepare(`SELECT * FROM workouts WHERE person_id IN (${qs(ids.length)}) AND date IN (${qs(dates.length)})`).bind(...ids, ...dates).all(),
    db.prepare(`SELECT person_id, date, manual_miles, minutes, types, splits, day_line, hidden FROM training_days WHERE person_id IN (${qs(ids.length)}) AND date IN (${qs(dates.length)})`).bind(...ids, ...dates).all(),
  ]);
  const who = new Map(people.results.map((p) => [p.id, p]));
  const activities = [];
  for (const d of page) {
    const p = who.get(d.person_id);
    const mine = p.id === me.id;
    const all = runs.results.filter((w) => w.person_id === d.person_id && w.date === d.date);
    // Others never see a private run; and if any run that day is private, nothing day-level (splits, summary) is shown either.
    const rs = mine ? all : all.filter((w) => !w.hidden);
    const day = dayRows.results.find((x) => x.person_id === d.person_id && x.date === d.date);
    const dayShared = mine || (p.share_splits === 1 && !all.some((w) => w.hidden) && !day?.hidden);
    const head = { person: { id: p.id, name: p.name, color: p.color }, date: d.date, private: !p.share_activities };
    // The day's splits and one-line summary go on the day's hardest session, once.
    let dayUsed = false;
    const dayBits = (cat) => {
      if (!dayShared || dayUsed || !day || (!day.splits && !day.day_line)) return {};
      if (!['workout', 'race'].includes(cat) && all.some((w) => ['workout', 'race'].includes(w.category))) return {};
      dayUsed = true;
      return { splits: day.splits || '', day_line: day.day_line || '' };
    };
    if (rs.length) {
      sessionsOf(rs).forEach((s) => activities.push({
        ...head, key: `${d.person_id}|${s.key}`, category: s.category, label: s.tag_label || '', title: s.title,
        start: s.start, miles: s.miles, minutes: s.minutes, pace: s.pace, avg_hr: s.avg_hr, elev_ft: s.elev_ft, track: s.track, parts: s.activities.length,
        ...dayBits(s.category),
        ...(mine ? { ids: s.activities.map((a) => a.id), hidden: s.activities.every((a) => rs.find((w) => w.strava_id === a.id)?.hidden) } : {}),
      }));
    } else if (day?.manual_miles > 0) {
      let types = [];
      try { types = JSON.parse(day.types || '[]'); } catch { /* ignore */ }
      const miles = Math.round((day.manual_miles || 0) * 100) / 100;
      const cat = types.find((t) => t !== 'strides') || 'easy';
      activities.push({
        ...head, key: `${d.person_id}|${d.date}#manual`, category: cat, label: '', title: '', start: '', miles,
        minutes: day.minutes ? Math.round(day.minutes) : null, pace: day.minutes && miles > 0.2 ? clockPace(day.minutes * 60 / miles) : null,
        avg_hr: null, elev_ft: null, track: false, parts: 0, manual: true,
        ...dayBits(cat),
        ...(mine ? { ids: [], hidden: !!day.hidden, date_key: d.date } : {}),
      });
    }
  }
  const last = page[page.length - 1];
  return { activities, next: more ? `${last.date}|${last.person_id}` : null };
}

// A run (or a hand-logged day) made private or public again. Only the runner's own.
export async function setActivityPrivacy(db, personId, { ids, date, hidden }) {
  const flag = hidden ? 1 : 0;
  const list = (Array.isArray(ids) ? ids : []).map((x) => str(x, 80)).filter(Boolean).slice(0, 20);
  if (list.length) {
    await db.prepare(`UPDATE workouts SET hidden = ? WHERE person_id = ? AND strava_id IN (${qs(list.length)})`).bind(flag, personId, ...list).run();
    return { ok: true };
  }
  if (!/^\d{4}-\d{2}-\d{2}$/.test(date || '')) throw new SocialError('Say which run.');
  await db.prepare('UPDATE training_days SET hidden = ? WHERE person_id = ? AND date = ?').bind(flag, personId, date).run();
  return { ok: true };
}

// ------------------------------------------------------------------ friends

// No 0, O, 1, I or L: a code gets read aloud and typed from a screenshot.
const CODE_CHARS = 'ABCDEFGHJKMNPQRSTUVWXYZ23456789';
const newCode = () => Array.from(crypto.getRandomValues(new Uint8Array(8)), (b) => CODE_CHARS[b % CODE_CHARS.length]).join('');

export async function friendCodeOf(db, personId) {
  const row = await db.prepare('SELECT friend_code FROM people WHERE id = ?').bind(personId).first();
  if (row?.friend_code) return row.friend_code;
  for (let i = 0; i < 5; i++) {
    const code = newCode();
    try {
      await db.prepare("UPDATE people SET friend_code = ? WHERE id = ? AND friend_code = ''").bind(code, personId).run();
      const got = await db.prepare('SELECT friend_code FROM people WHERE id = ?').bind(personId).first();
      if (got?.friend_code) return got.friend_code;
    } catch { /* a code collision: try another */ }
  }
  throw new SocialError('Could not make a friend code. Try again.');
}

export async function friendsView(db, me) {
  const code = await friendCodeOf(db, me.id);
  const rows = (await db.prepare(
    `SELECT f.person_id, f.friend_id, f.status, p.id AS other_id, p.name, p.color FROM friends f
     JOIN people p ON p.id = CASE WHEN f.person_id = ?1 THEN f.friend_id ELSE f.person_id END
     WHERE f.person_id = ?1 OR f.friend_id = ?1 ORDER BY p.name COLLATE NOCASE`
  ).bind(me.id).all()).results;
  const who = (r) => ({ id: r.other_id, name: r.name, color: r.color });
  return {
    code,
    friends: rows.filter((r) => r.status === 'accepted').map(who),
    incoming: rows.filter((r) => r.status === 'pending' && r.friend_id === me.id).map(who),
    outgoing: rows.filter((r) => r.status === 'pending' && r.person_id === me.id).map(who),
  };
}

// Ask someone to be friends: by their code, or by id when you share a team. If they already asked you, that accepts.
export async function requestFriend(db, me, { code, personId }) {
  let other = null;
  const c = str(code, 20).toUpperCase().replace(/[^A-Z0-9]/g, '');
  if (c) other = await db.prepare('SELECT id, name FROM people WHERE friend_code = ?').bind(c).first();
  else if (personId) {
    other = await db.prepare(
      `SELECT p.id, p.name FROM people p WHERE p.id = ? AND EXISTS (
         SELECT 1 FROM team_members a JOIN team_members b ON a.team_id = b.team_id WHERE a.person_id = ? AND b.person_id = p.id)`
    ).bind(str(personId, 80), me.id).first();
  }
  if (!other) throw new SocialError('No runner has that code. Check it with them and try again.');
  if (other.id === me.id) throw new SocialError('That is your own code.');
  const theirs = await db.prepare('SELECT status FROM friends WHERE person_id = ? AND friend_id = ?').bind(other.id, me.id).first();
  const mine = await db.prepare('SELECT status FROM friends WHERE person_id = ? AND friend_id = ?').bind(me.id, other.id).first();
  if (theirs?.status === 'accepted' || mine?.status === 'accepted') return { status: 'accepted', name: other.name };
  if (theirs?.status === 'pending') {
    await db.prepare("UPDATE friends SET status = 'accepted' WHERE person_id = ? AND friend_id = ?").bind(other.id, me.id).run();
    return { status: 'accepted', name: other.name };
  }
  if (!mine) await db.prepare("INSERT INTO friends (person_id, friend_id, status, created_at) VALUES (?, ?, 'pending', ?)").bind(me.id, other.id, Date.now()).run();
  return { status: 'pending', name: other.name };
}

export async function respondFriend(db, me, personId, accept) {
  const id = str(personId, 80);
  if (accept) await db.prepare("UPDATE friends SET status = 'accepted' WHERE person_id = ? AND friend_id = ? AND status = 'pending'").bind(id, me.id).run();
  else await db.prepare('DELETE FROM friends WHERE person_id = ? AND friend_id = ?').bind(id, me.id).run();
  return { ok: true };
}

// Unfriend, cancel a request you sent, or decline one: either direction.
export async function removeFriend(db, me, personId) {
  const id = str(personId, 80);
  await db.prepare('DELETE FROM friends WHERE (person_id = ?1 AND friend_id = ?2) OR (person_id = ?2 AND friend_id = ?1)').bind(me.id, id).run();
  return { ok: true };
}

// ------------------------------------------------------------------ the billboard

// What a team's leaders usually pin: the team's own page, meets and results, state and section information, forms.
export const BOARD_SECTIONS = ['Team page', 'Meets and results', 'League, city and state', 'Forms and eligibility', 'Gear and fundraising', 'Other'];
export const STANDARD_LEVELS = ['Team', 'League', 'City', 'Section', 'State', 'Other'];
export const STANDARD_EVENTS = ['100', '200', '400', '800', '1600', '3200', '5K', '1600 relay', '3200 relay', '300H', '110H', '100H', '400H', '2000 SC', '3000 SC', 'Other'];

const cleanUrl = (u) => {
  let s = str(u, 500);
  if (s && !/^[a-z][a-z0-9+.-]*:/i.test(s)) s = 'https://' + s;
  try {
    const url = new URL(s);
    if (!['http:', 'https:'].includes(url.protocol) || !url.hostname.includes('.')) return '';
    return url.toString();
  } catch { return ''; }
};

export async function boardView(db, teamId) {
  const [links, standards] = await Promise.all([
    db.prepare('SELECT id, section, title, url, note, created_at FROM board_links WHERE team_id = ? ORDER BY section, created_at').bind(teamId).all(),
    db.prepare('SELECT id, level, event, gender, time, note FROM team_standards WHERE team_id = ? ORDER BY level, event, gender').bind(teamId).all(),
  ]);
  return { links: links.results, standards: standards.results, sections: BOARD_SECTIONS, levels: STANDARD_LEVELS, events: STANDARD_EVENTS };
}

export async function addBoardLink(db, teamId, me, b) {
  const title = str(b.title, 100);
  const url = cleanUrl(b.url);
  if (!title) throw new SocialError('Give the link a title.');
  if (!url) throw new SocialError('That does not look like a web link. Try https://…');
  const count = (await db.prepare('SELECT COUNT(*) AS n FROM board_links WHERE team_id = ?').bind(teamId).first())?.n || 0;
  if (count >= 60) throw new SocialError('The billboard is full (60 links). Remove one first.');
  const section = BOARD_SECTIONS.includes(b.section) ? b.section : 'Other';
  const id = 'bl_' + crypto.randomUUID();
  await db.prepare('INSERT INTO board_links (id, team_id, section, title, url, note, created_by, created_at) VALUES (?, ?, ?, ?, ?, ?, ?, ?)')
    .bind(id, teamId, section, title, url, str(b.note, 200), me.id, Date.now()).run();
  return { id, section, title, url, note: str(b.note, 200) };
}

export async function deleteBoardLink(db, teamId, id) {
  await db.prepare('DELETE FROM board_links WHERE id = ? AND team_id = ?').bind(str(id, 80), teamId).run();
  return { ok: true };
}

// A qualifying time: "17:30", "4:45.2" or "52.4". Stored as typed once it parses.
export async function addStandard(db, teamId, me, b) {
  const time = str(b.time, 12);
  if (!/^(\d{1,2}:)?\d{1,2}(\.\d{1,2})?$/.test(time) || !(parseTime(time) > 0)) throw new SocialError('A time looks like 52.4, 4:45 or 17:30.');
  const event = str(b.event, 30);
  if (!event) throw new SocialError('Pick an event.');
  const count = (await db.prepare('SELECT COUNT(*) AS n FROM team_standards WHERE team_id = ?').bind(teamId).first())?.n || 0;
  if (count >= 200) throw new SocialError('That is a lot of standards (200). Remove some first.');
  const level = STANDARD_LEVELS.includes(b.level) ? b.level : 'Other';
  const gender = ['Girls', 'Boys'].includes(b.gender) ? b.gender : '';
  const id = 'qs_' + crypto.randomUUID();
  await db.prepare('INSERT INTO team_standards (id, team_id, level, event, gender, time, note, created_by, created_at) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?)')
    .bind(id, teamId, level, event, gender, time, str(b.note, 120), me.id, Date.now()).run();
  return { id, level, event, gender, time, note: str(b.note, 120) };
}

export async function deleteStandard(db, teamId, id) {
  await db.prepare('DELETE FROM team_standards WHERE id = ? AND team_id = ?').bind(str(id, 80), teamId).run();
  return { ok: true };
}
