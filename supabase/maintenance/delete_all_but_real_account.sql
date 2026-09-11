-- ============================================================================
-- Delete every account EXCEPT niccosphill@gmail.com.
--
-- WHY THE PLAIN DELETE FAILS ("Database error deleting user"):
--   auth.users delete -> cascades to exercises (user_id FK is CASCADE)
--                     -> blocked by workout_exercises.exercise_id, which is
--                        ON DELETE RESTRICT and still references them.
--   RESTRICT is checked immediately, so the whole delete aborts.
--
-- FIX: remove the workout tree first. Deleting workouts cascades
--      workout_exercises -> workout_sets; deleting workout_templates cascades
--      workout_template_exercises. Once nothing references the exercises,
--      the user delete cascades cleanly.
--
-- Keeps: niccosphill@gmail.com — 5 buckets, 5 goals, 24 workouts, 387 sets.
-- IRREVERSIBLE.
-- ============================================================================

BEGIN;

-- Guard: abort if the account to keep is missing, so a typo can never
-- escalate this into "delete everyone".
DO $$
BEGIN
  IF NOT EXISTS (SELECT 1 FROM auth.users WHERE email = 'niccosphill@gmail.com') THEN
    RAISE EXCEPTION 'Account to keep not found — aborting';
  END IF;
END $$;

CREATE TEMP TABLE _doomed ON COMMIT DROP AS
SELECT id FROM auth.users WHERE email IS DISTINCT FROM 'niccosphill@gmail.com';

-- 1. Workout tree first — clears the RESTRICT references.
DELETE FROM public.workouts          WHERE user_id IN (SELECT id FROM _doomed);
DELETE FROM public.workout_templates WHERE user_id IN (SELECT id FROM _doomed);

-- 2. Now the accounts delete cleanly; everything else cascades from auth.users.
DELETE FROM auth.users WHERE id IN (SELECT id FROM _doomed);

COMMIT;

SELECT left(u.email,26) AS remaining_account,
       (SELECT count(*) FROM auth.users) AS total_users,
       (SELECT count(*) FROM public.buckets  WHERE user_id = u.id) AS buckets,
       (SELECT count(*) FROM public.workouts WHERE user_id = u.id) AS workouts,
       (SELECT count(*) FROM public.workout_sets ws
          JOIN public.workout_exercises we ON we.id = ws.workout_exercise_id
          JOIN public.workouts w ON w.id = we.workout_id
         WHERE w.user_id = u.id) AS sets
  FROM auth.users u;
