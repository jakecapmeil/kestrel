-- Friends (a general feed like Strava, no team needed), what a feed card shows, and the team billboard.
--   people.friend_code: a short code a runner shares so friends can add them. Made on first use.
--   people.share_splits: 1 = teammates and friends also see the day's splits and one-line summary. Off by default.
--   workouts.hidden / training_days.hidden: 1 = a private run or day: never in anyone else's feed.
--   friends: one row per request. status 'pending' (person_id asked friend_id) or 'accepted'.
--   board_links: links the team's leaders pin to the billboard (team page, state meet info, forms).
--   team_standards: qualifying times a leader enters (city, section, state), by event and gender.
--   Run before deploying code that reads it (npm run migrate:remote).
ALTER TABLE people ADD COLUMN friend_code TEXT NOT NULL DEFAULT '';
ALTER TABLE people ADD COLUMN share_splits INTEGER NOT NULL DEFAULT 0;
ALTER TABLE workouts ADD COLUMN hidden INTEGER NOT NULL DEFAULT 0;
ALTER TABLE training_days ADD COLUMN hidden INTEGER NOT NULL DEFAULT 0;
CREATE UNIQUE INDEX idx_people_friend_code ON people(friend_code) WHERE friend_code != '';

CREATE TABLE friends (
  person_id  TEXT NOT NULL REFERENCES people(id) ON DELETE CASCADE,
  friend_id  TEXT NOT NULL REFERENCES people(id) ON DELETE CASCADE,
  status     TEXT NOT NULL DEFAULT 'pending' CHECK (status IN ('pending', 'accepted')),
  created_at INTEGER NOT NULL DEFAULT 0,
  PRIMARY KEY (person_id, friend_id)
);
CREATE INDEX idx_friends_friend ON friends(friend_id);

CREATE TABLE board_links (
  id         TEXT PRIMARY KEY,
  team_id    TEXT NOT NULL REFERENCES teams(id) ON DELETE CASCADE,
  section    TEXT NOT NULL DEFAULT '',
  title      TEXT NOT NULL,
  url        TEXT NOT NULL,
  note       TEXT NOT NULL DEFAULT '',
  created_by TEXT NOT NULL DEFAULT '',
  created_at INTEGER NOT NULL DEFAULT 0
);
CREATE INDEX idx_board_links_team ON board_links(team_id);

CREATE TABLE team_standards (
  id         TEXT PRIMARY KEY,
  team_id    TEXT NOT NULL REFERENCES teams(id) ON DELETE CASCADE,
  level      TEXT NOT NULL,
  event      TEXT NOT NULL,
  gender     TEXT NOT NULL DEFAULT '',
  time       TEXT NOT NULL,
  note       TEXT NOT NULL DEFAULT '',
  created_by TEXT NOT NULL DEFAULT '',
  created_at INTEGER NOT NULL DEFAULT 0
);
CREATE INDEX idx_team_standards_team ON team_standards(team_id);
