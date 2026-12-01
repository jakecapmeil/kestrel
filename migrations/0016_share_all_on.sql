-- Sharing is on for everyone by default: weekly miles, recent activities, and splits plus the day summary.
-- Any run can still be made private from the feed, and each person can turn these off in their profile.
UPDATE people SET share_miles = 1, share_activities = 1, share_splits = 1;
