-- ============================================================================
-- LifeMap — PRE-FLIGHT (read-only). Run this BEFORE reset_user_data.sql.
-- Shows what the reset would delete. Deletes nothing.
-- Workout data is listed separately as PRESERVED.
-- ============================================================================
WITH t AS (
  SELECT id, email, created_at, last_sign_in_at
    FROM auth.users
   WHERE lower(email) = lower('niccosphill@gmail.com')
)
SELECT 'MATCHED USERS (must be exactly 1)' AS item,
       count(*)::text AS value FROM t
UNION ALL SELECT '  user id',        coalesce((SELECT id::text FROM t), '** NOT FOUND **')
UNION ALL SELECT '  onboarding_state',
                 coalesce((SELECT onboarding_state::text FROM public.profiles
                            WHERE id IN (SELECT id FROM t)), 'no profile row')
UNION ALL SELECT '  last sign-in',
                 coalesce((SELECT last_sign_in_at::text FROM t), 'never')
UNION ALL SELECT '--- rows to be deleted ---', ''
UNION ALL SELECT 'buckets',            (SELECT count(*)::text FROM public.buckets            WHERE user_id IN (SELECT id FROM t))
UNION ALL SELECT 'chief_goals',        (SELECT count(*)::text FROM public.chief_goals        WHERE user_id IN (SELECT id FROM t))
UNION ALL SELECT 'chief_goal_progress',(SELECT count(*)::text FROM public.chief_goal_progress WHERE user_id IN (SELECT id FROM t))
UNION ALL SELECT 'sub_goals',          (SELECT count(*)::text FROM public.sub_goals          WHERE user_id IN (SELECT id FROM t))
UNION ALL SELECT 'tasks',              (SELECT count(*)::text FROM public.tasks              WHERE user_id IN (SELECT id FROM t))
UNION ALL SELECT 'blocks',             (SELECT count(*)::text FROM public.blocks             WHERE user_id IN (SELECT id FROM t))
UNION ALL SELECT 'day_plans',          (SELECT count(*)::text FROM public.day_plans          WHERE user_id IN (SELECT id FROM t))
UNION ALL SELECT 'track_logs',         (SELECT count(*)::text FROM public.track_logs         WHERE user_id IN (SELECT id FROM t))
UNION ALL SELECT 'bucket_notes',       (SELECT count(*)::text FROM public.bucket_notes       WHERE user_id IN (SELECT id FROM t))
UNION ALL SELECT 'journal_entries',    (SELECT count(*)::text FROM public.journal_entries    WHERE user_id IN (SELECT id FROM t))
UNION ALL SELECT 'events',             (SELECT count(*)::text FROM public.events             WHERE user_id IN (SELECT id FROM t))
UNION ALL SELECT 'unlocks',            (SELECT count(*)::text FROM public.unlocks            WHERE user_id IN (SELECT id FROM t))
UNION ALL SELECT 'notifications_log',  (SELECT count(*)::text FROM public.notifications_log  WHERE user_id IN (SELECT id FROM t))
UNION ALL SELECT 'push_subscriptions', (SELECT count(*)::text FROM public.push_subscriptions WHERE user_id IN (SELECT id FROM t))
UNION ALL SELECT 'fitbit_data',        (SELECT count(*)::text FROM public.fitbit_data        WHERE user_id IN (SELECT id FROM t))
UNION ALL SELECT '--- PRESERVED: workout data ---', ''
UNION ALL SELECT 'workouts (KEPT)',           (SELECT count(*)::text FROM public.workouts          WHERE user_id IN (SELECT id FROM t))
UNION ALL SELECT 'workout_sets (KEPT)',       (SELECT count(*)::text FROM public.workout_sets ws
                                                 JOIN public.workout_exercises we ON we.id = ws.workout_exercise_id
                                                 JOIN public.workouts w ON w.id = we.workout_id
                                                WHERE w.user_id IN (SELECT id FROM t))
UNION ALL SELECT 'workout_templates (KEPT)',  (SELECT count(*)::text FROM public.workout_templates WHERE user_id IN (SELECT id FROM t))
UNION ALL SELECT 'custom exercises (KEPT)',   (SELECT count(*)::text FROM public.exercises         WHERE user_id IN (SELECT id FROM t))
UNION ALL SELECT 'heaviest set ever (lb/kg, KEPT)',
                                              coalesce((SELECT max(ws.weight)::text FROM public.workout_sets ws
                                                 JOIN public.workout_exercises we ON we.id = ws.workout_exercise_id
                                                 JOIN public.workouts w ON w.id = we.workout_id
                                                WHERE w.user_id IN (SELECT id FROM t)), 'none')
UNION ALL SELECT '--- also preserved ---', ''
UNION ALL SELECT 'global starter exercises (NOT deleted)',
                                       (SELECT count(*)::text FROM public.exercises WHERE user_id IS NULL)
UNION ALL SELECT 'other users (NOT touched)',
                                       (SELECT count(*)::text FROM auth.users WHERE id NOT IN (SELECT id FROM t));
