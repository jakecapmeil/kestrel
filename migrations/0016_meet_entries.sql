-- What is run at a meet and who from the team is entered in what. Run before deploying code that reads it
-- (npm run migrate:remote). Undo: migrations_AI/0016_meet_entries.down.sql (see migrations_AI/README.md).
--   meet_events: the races and field events held at one meet (an events row of type 'meet'), in order.
--   meet_entries: a teammate entered in one of them, with an optional note (a seed time, a heat, a relay leg).
-- Whoever added the meet, a captain or the owner sets both; an athlete can also enter or withdraw themself.
CREATE TABLE IF NOT EXISTS meet_events (
  id         TEXT PRIMARY KEY,
  meet_id    TEXT NOT NULL REFERENCES events(id) ON DELETE CASCADE,
  team_id    TEXT NOT NULL REFERENCES teams(id) ON DELETE CASCADE,
  name       TEXT NOT NULL,
  sort       INTEGER NOT NULL DEFAULT 0,
  created_by TEXT NOT NULL DEFAULT '',
  created_at INTEGER NOT NULL
);
CREATE INDEX IF NOT EXISTS idx_meet_events ON meet_events(meet_id, sort);

CREATE TABLE IF NOT EXISTS meet_entries (
  meet_event_id TEXT NOT NULL REFERENCES meet_events(id) ON DELETE CASCADE,
  person_id     TEXT NOT NULL REFERENCES people(id) ON DELETE CASCADE,
  team_id       TEXT NOT NULL REFERENCES teams(id) ON DELETE CASCADE,
  note          TEXT DEFAULT '',
  created_by    TEXT NOT NULL DEFAULT '',
  created_at    INTEGER NOT NULL,
  PRIMARY KEY (meet_event_id, person_id)
);
CREATE INDEX IF NOT EXISTS idx_meet_entries_person ON meet_entries(person_id);
