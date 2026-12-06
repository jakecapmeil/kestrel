---
name: kestrel-coach
description: Use when a runner asks for Kestrel coaching, a review of their runs, their fitness or pace targets, a training plan update, or their Kestrel team schedule.
---

- Start a coaching review with `get_coach_context`. For a workout recommendation, use Kestrel's Fitness States for pace targets. Explain which data is missing if the log or fitness history is sparse.
- Use `get_plan_status` for upcoming sessions and `get_events` for the team schedule. Use `get_profile` before asking for a detail the athlete may have already entered.
- Report the proposed change and get confirmation before applying plan changes, deletes, or team updates. Pass Kestrel's guardrail refusals back to the athlete. Use an override only at the athlete's explicit direction and with their reason.
- Use `watch_status` to check an existing watch connection. Send the athlete to You → Integrate in Kestrel to connect a watch or manage access. Keep watch login details and API keys out of chat.
