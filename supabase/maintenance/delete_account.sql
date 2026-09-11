-- ============================================================================
-- LifeMap -- delete ONE account and all of its data, by email.
--
-- Edit the email on the line marked <<< EDIT, then run in:
--   Supabase dashboard -> SQL Editor (project icbqwrlndzuflnasffbl)
--
-- Once 20260911_user_delete_unblock.sql is applied you can delete the user
-- straight from the dashboard Authentication tab instead -- this script is the
-- manual path, and stays useful for deleting by email in one shot.
--
-- WHY A PLAIN DELETE FAILS ("Database error deleting user"):
--   auth.users delete -> cascades to exercises (user_id FK is CASCADE)
--                     -> blocked by workout_exercises.exercise_id, which is
--                        ON DELETE RESTRICT and still references them.
--   RESTRICT is checked immediately, so the whole delete aborts. Clearing the
--   workout tree first removes those references.
--
-- IRREVERSIBLE.
-- ============================================================================

BEGIN;

CREATE TEMP TABLE _doomed ON COMMIT DROP AS
SELECT id, email FROM auth.users
 WHERE lower(email) = lower('dummy@lifemaptest.com');   -- <<< EDIT

-- Guard: exactly one account, or abort. A typo can never widen the blast
-- radius into "delete everyone".
DO $$
BEGIN
  IF (SELECT count(*) FROM _doomed) <> 1 THEN
    RAISE EXCEPTION 'Expected exactly 1 matching account, found %. Aborting.',
      (SELECT count(*) FROM _doomed);
  END IF;
END $$;

-- 1. Workout tree first -- clears the RESTRICT references.
--    workouts          -> cascades workout_exercises -> workout_sets
--    workout_templates -> cascades workout_template_exercises
DELETE FROM public.workouts          WHERE user_id IN (SELECT id FROM _doomed);
DELETE FROM public.workout_templates WHERE user_id IN (SELECT id FROM _doomed);

-- 2. Everything else cascades from auth.users.
--    Global starter exercises (user_id IS NULL) are untouched.
DELETE FROM auth.users WHERE id IN (SELECT id FROM _doomed);

COMMIT;

SELECT (SELECT count(*) FROM auth.users) AS accounts_remaining;
