-- ============================================================================
-- Multiple goals per bucket — one chief (primary) + supporting goals.
--
-- Supersedes the §19 singleton: previously one_active_chief_goal_per_bucket
-- allowed exactly one active chief_goal per bucket. Now a bucket may hold
-- several active goals, of which AT MOST ONE is the chief (is_primary).
--
-- The "soft cap 3" is enforced in the app (warn, don't block), not here.
-- ============================================================================

-- 1. Retire the singleton.
DROP INDEX IF EXISTS public.one_active_chief_goal_per_bucket;

-- 2. Flag the chief.
ALTER TABLE public.chief_goals
  ADD COLUMN IF NOT EXISTS is_primary boolean NOT NULL DEFAULT false;

-- 3. Backfill: every bucket's existing active goal becomes its chief.
--    DISTINCT ON keeps this correct even if a bucket somehow holds several.
UPDATE public.chief_goals cg
   SET is_primary = true
  FROM (
    SELECT DISTINCT ON (bucket_id) id
      FROM public.chief_goals
     WHERE status = 'active'
     ORDER BY bucket_id, created_at
  ) first_per_bucket
 WHERE cg.id = first_per_bucket.id
   AND cg.is_primary = false;

-- 4. At most one CHIEF per bucket (the singleton, narrowed to primaries).
CREATE UNIQUE INDEX IF NOT EXISTS one_primary_chief_goal_per_bucket
  ON public.chief_goals(bucket_id) WHERE (status = 'active' AND is_primary);

-- 5. Ordering support for "chief first, then by age".
CREATE INDEX IF NOT EXISTS idx_chief_goals_bucket_primary
  ON public.chief_goals(bucket_id, is_primary DESC, created_at);

-- ---------------------------------------------------------------------------
-- 6. Atomic chief swap.
--    Demote-then-promote in one statement pair inside one transaction, so the
--    partial unique index never sees two primaries. SECURITY INVOKER (default)
--    keeps the owner_only RLS policy in force — a caller cannot touch another
--    user's goals.
-- ---------------------------------------------------------------------------
CREATE OR REPLACE FUNCTION public.set_primary_chief_goal(p_goal_id uuid)
RETURNS void
LANGUAGE plpgsql
SET search_path = public
AS $$
DECLARE
  v_bucket uuid;
BEGIN
  -- RLS restricts this SELECT to the caller's own rows.
  SELECT bucket_id INTO v_bucket
    FROM chief_goals
   WHERE id = p_goal_id AND status = 'active';

  IF v_bucket IS NULL THEN
    RAISE EXCEPTION 'No active goal % you can access', p_goal_id;
  END IF;

  UPDATE chief_goals
     SET is_primary = false
   WHERE bucket_id = v_bucket AND status = 'active' AND is_primary;

  UPDATE chief_goals
     SET is_primary = true
   WHERE id = p_goal_id;
END;
$$;

GRANT EXECUTE ON FUNCTION public.set_primary_chief_goal(uuid) TO authenticated;

-- ---------------------------------------------------------------------------
-- 7. Onboarding still seeds one goal per bucket — now explicitly the chief.
--    Rest of the function is unchanged from 20260605000001.
-- ---------------------------------------------------------------------------
CREATE OR REPLACE FUNCTION public.complete_onboarding(p_buckets jsonb)
RETURNS void
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path = public
AS $$
DECLARE
  v_uid uuid := auth.uid();
BEGIN
  IF v_uid IS NULL THEN
    RAISE EXCEPTION 'Not authenticated';
  END IF;

  IF jsonb_array_length(p_buckets) < 1 OR jsonb_array_length(p_buckets) > 5 THEN
    RAISE EXCEPTION 'Expected 1-5 buckets, got %', jsonb_array_length(p_buckets);
  END IF;

  IF EXISTS (
    SELECT 1 FROM profiles WHERE id = v_uid AND onboarding_state = 'complete'
  ) THEN
    RETURN;
  END IF;

  DELETE FROM buckets WHERE user_id = v_uid;

  WITH new_buckets AS (
    INSERT INTO buckets (user_id, name, color, state, sort_order)
    SELECT
      v_uid,
      b->>'name',
      (b->>'color')::accent_slot,
      'steady',
      (b->>'sort_order')::int
    FROM jsonb_array_elements(p_buckets) b
    RETURNING id, sort_order
  )
  INSERT INTO chief_goals (user_id, bucket_id, title, deadline, status, is_primary)
  SELECT
    v_uid,
    nb.id,
    b->>'goal_title',
    NULLIF(b->>'goal_deadline', '')::date,
    'active'::goal_status,
    true
  FROM jsonb_array_elements(p_buckets) b
  JOIN new_buckets nb ON nb.sort_order = (b->>'sort_order')::int;

  UPDATE profiles
  SET onboarding_state = 'complete', updated_at = now()
  WHERE id = v_uid;
END;
$$;

GRANT EXECUTE ON FUNCTION public.complete_onboarding(jsonb) TO authenticated;
