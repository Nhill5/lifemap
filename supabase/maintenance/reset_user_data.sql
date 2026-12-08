-- ============================================================================
-- LifeMap — wipe one user's data, KEEP their login
-- Target: niccosphill@gmail.com
--
-- Result: auth user + profile row survive (same password, same email);
--         planning/goal content is gone; onboarding runs fresh.
--         *** ALL WORKOUT DATA IS PRESERVED *** (workouts, sets, templates,
--         custom exercises, PR history).
--
-- Run in: Supabase dashboard -> SQL Editor, project icbqwrlndzuflnasffbl
-- IRREVERSIBLE. Take a backup first if the dogfood history matters.
-- ============================================================================

BEGIN;

-- Resolve the target once. Fails loudly rather than silently wiping nothing.
CREATE TEMP TABLE _target ON COMMIT DROP AS
SELECT id FROM auth.users WHERE lower(email) = lower('niccosphill@gmail.com');

DO $$
BEGIN
  IF (SELECT count(*) FROM _target) <> 1 THEN
    RAISE EXCEPTION 'Expected exactly 1 matching user, found %. Aborting.',
      (SELECT count(*) FROM _target);
  END IF;
END $$;

-- ---------------------------------------------------------------------------
-- 1./2. WORKOUT DATA IS DELIBERATELY PRESERVED.
--
--   NOT deleted: workouts, workout_exercises, workout_sets,
--                workout_templates, workout_template_exercises,
--                and custom exercises.
--
--   Safe because the workout tree has exactly one FK pointing outward:
--   workouts.block_id -> blocks(id) ON DELETE SET NULL. Step 3 deletes
--   blocks, which simply nulls that column. The workout rows survive with
--   their full set/rep/weight history and PR records intact.
--
--   Custom exercises must stay regardless: workout_exercises.exercise_id and
--   workout_template_exercises.exercise_id are ON DELETE RESTRICT, so
--   deleting them while workouts reference them would abort the transaction.
-- ---------------------------------------------------------------------------

-- ---------------------------------------------------------------------------
-- 3. Schedule + planning.
--    tasks.bucket_id and blocks.sub_goal_id/task_id are ON DELETE SET NULL,
--    so they do NOT cascade from buckets -- delete them explicitly.
-- ---------------------------------------------------------------------------
DELETE FROM public.blocks     WHERE user_id IN (SELECT id FROM _target);
DELETE FROM public.tasks      WHERE user_id IN (SELECT id FROM _target);
DELETE FROM public.day_plans  WHERE user_id IN (SELECT id FROM _target);

-- ---------------------------------------------------------------------------
-- 4. Goal tree. Explicit even where cascades cover it, so the intent is on
--    the record and the row counts are visible.
-- ---------------------------------------------------------------------------
DELETE FROM public.track_logs          WHERE user_id IN (SELECT id FROM _target);
DELETE FROM public.chief_goal_progress WHERE user_id IN (SELECT id FROM _target);
DELETE FROM public.bucket_notes        WHERE user_id IN (SELECT id FROM _target);
DELETE FROM public.sub_goals           WHERE user_id IN (SELECT id FROM _target);
DELETE FROM public.chief_goals         WHERE user_id IN (SELECT id FROM _target);
DELETE FROM public.buckets             WHERE user_id IN (SELECT id FROM _target);

-- ---------------------------------------------------------------------------
-- 5. Logs, rewards, integrations, devices.
-- ---------------------------------------------------------------------------
DELETE FROM public.journal_entries    WHERE user_id IN (SELECT id FROM _target);
DELETE FROM public.events             WHERE user_id IN (SELECT id FROM _target);
DELETE FROM public.unlocks            WHERE user_id IN (SELECT id FROM _target);
DELETE FROM public.notifications_log  WHERE user_id IN (SELECT id FROM _target);
DELETE FROM public.push_subscriptions WHERE user_id IN (SELECT id FROM _target);
DELETE FROM public.fitbit_data        WHERE user_id IN (SELECT id FROM _target);
DELETE FROM public.fitbit_tokens      WHERE user_id IN (SELECT id FROM _target);
DELETE FROM public.fitbit_connections WHERE user_id IN (SELECT id FROM _target);

-- ---------------------------------------------------------------------------
-- 6. Re-arm onboarding. ProtectedRoute.tsx:13 redirects to /onboarding
--    whenever onboarding_state <> 'complete'. 'not_started' is the column default.
--    Keep the profile ROW -- it is created by the on_auth_user_created trigger
--    and is not recreated for an existing user.
-- ---------------------------------------------------------------------------
UPDATE public.profiles
   SET onboarding_state = 'not_started',
       updated_at       = now()
 WHERE id IN (SELECT id FROM _target);

-- Optional: also clear onboarding-collected preferences.
-- Uncomment to reset the daily-rhythm answers back to defaults.
-- UPDATE public.profiles
--    SET wake_time = NULL,
--        sleep_time = NULL,
--        accountability_dial = 'balanced',
--        notification_windows = NULL,
--        quiet_hours = NULL,
--        timezone = 'UTC',
--        updated_at = now()
--  WHERE id IN (SELECT id FROM _target);

COMMIT;
