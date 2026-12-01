-- Undoes migrations/0016_meet_entries.sql.
DROP TABLE IF EXISTS meet_entries;
DROP TABLE IF EXISTS meet_events;
DELETE FROM d1_migrations WHERE name = '0016_meet_entries.sql';
