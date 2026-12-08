-- ============================================================================
-- Make deleting an auth user actually work.
--
-- THE BUG
--   Deleting a row from auth.users cascades into public.exercises (custom
--   exercises are ON DELETE CASCADE from the owner). But two FKs point AT
--   exercises with ON DELETE RESTRICT:
--     workout_exercises.exercise_id
--     workout_template_exercises.exercise_id
--   RESTRICT is checked immediately, before the sibling cascade through
--   workouts/workout_templates has had a chance to remove those referencing
--   rows. So the delete aborts and the Supabase dashboard reports
--   "Database error deleting user".
--
-- THE FIX
--   A BEFORE DELETE trigger on auth.users that tears down the user's workout
--   tree first -- the same order the manual maintenance script proved works:
--     delete workouts          -> cascades workout_exercises -> workout_sets
--     delete workout_templates -> cascades workout_template_exercises
--   Once nothing references their exercises, the auth.users delete cascades
--   cleanly through every other table.
--
--   RESTRICT is left in place on purpose: it still stops anyone deleting a
--   single exercise that a logged workout depends on. This only sequences the
--   teardown for a full account delete.
--
--   Global starter exercises (user_id IS NULL) are untouched.
-- ============================================================================

CREATE OR REPLACE FUNCTION public.handle_auth_user_deleted()
RETURNS trigger
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path = public
AS $$
BEGIN
  -- Cascades workout_exercises -> workout_sets.
  DELETE FROM public.workouts          WHERE user_id = OLD.id;
  -- Cascades workout_template_exercises.
  DELETE FROM public.workout_templates WHERE user_id = OLD.id;
  -- Their custom exercises are now unreferenced; the auth.users cascade
  -- removes them, along with every other user-owned table.
  RETURN OLD;
END;
$$;

DROP TRIGGER IF EXISTS on_auth_user_deleted ON auth.users;

CREATE TRIGGER on_auth_user_deleted
  BEFORE DELETE ON auth.users
  FOR EACH ROW EXECUTE FUNCTION public.handle_auth_user_deleted();
