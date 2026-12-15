-- Steps: sub-goals that never go on the calendar.
--
-- A step is a milestone or a "someday" item under a goal ("195 lb bench by
-- Jan 4", "book the AWS exam", "learn barre chords"). It has an optional
-- target date, can be ticked off, and keeps a manual order. Done steps use
-- status 'achieved' with done_at set; dropped steps use 'abandoned'.
--
-- Additive and backward compatible: existing schedule_it / track_it rows are
-- untouched. The app filters sub-goals by type everywhere; the agent API lists
-- and resolves only schedule_it / track_it (SUB_GOAL_API_TYPES), so deploy that
-- agent-api version before or with this migration. Steps are not in the API yet.
-- sub_goals already has RLS (user_id = auth.uid()), which covers steps.

ALTER TYPE public.sub_goal_type ADD VALUE IF NOT EXISTS 'step';

ALTER TABLE public.sub_goals
  ADD COLUMN IF NOT EXISTS target_date date,
  ADD COLUMN IF NOT EXISTS done_at     timestamptz,
  ADD COLUMN IF NOT EXISTS sort_order  integer NOT NULL DEFAULT 0;

COMMENT ON COLUMN public.sub_goals.target_date IS 'step only: optional "by" date; null = later / someday';
COMMENT ON COLUMN public.sub_goals.done_at     IS 'step only: when it was ticked off';
COMMENT ON COLUMN public.sub_goals.sort_order  IS 'step only: manual order within its bucket';
