-- Undoes migrations/0017_meet_event_times.sql.
ALTER TABLE meet_events DROP COLUMN start_time;
DELETE FROM d1_migrations WHERE name = '0017_meet_event_times.sql';
