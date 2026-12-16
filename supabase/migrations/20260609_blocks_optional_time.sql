-- Untimed blocks (§25.4): start/end time become optional. An untimed block
-- is a to-do for that day ("anytime today"); a timed one sits on the timeline.

alter table public.blocks alter column start_time drop not null;
alter table public.blocks alter column end_time drop not null;
