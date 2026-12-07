-- ============================================================================
-- Agent API: authenticate + rate-limit in one atomic step.
--
-- The edge function's in-memory limiter was per isolate, and Supabase fans a
-- burst out across isolates — 80 concurrent requests got zero 429s. The
-- counter now lives on the key row: a fixed 60-second window, bumped under a
-- row lock, so the limit holds no matter which isolate answers.
--
-- One call replaces the old lookup + last_used_at update: resolve the key by
-- hash, stamp last_used_at, count the request, and say how long to wait if
-- it's over. service_role only — the browser never calls this.
-- ============================================================================

ALTER TABLE public.api_keys
  ADD COLUMN IF NOT EXISTS rl_window_start timestamptz,
  ADD COLUMN IF NOT EXISTS rl_count integer NOT NULL DEFAULT 0;
-- (No grant change: authenticated keeps its column-level SELECT on the
--  original columns only, so these stay invisible to the browser.)

CREATE OR REPLACE FUNCTION public.agent_api_authenticate(p_hash text, p_limit integer DEFAULT 60)
RETURNS TABLE (key_id uuid, user_id uuid, scopes text[], retry_after integer)
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path = public
AS $$
DECLARE
  k       api_keys%ROWTYPE;
  v_now   timestamptz := clock_timestamp();
  v_start timestamptz;
  v_count integer;
BEGIN
  SELECT * INTO k FROM api_keys
   WHERE key_hash = p_hash AND revoked_at IS NULL
   FOR UPDATE;
  IF NOT FOUND THEN
    RETURN;                                   -- no row → 401 upstream
  END IF;

  IF k.rl_window_start IS NULL OR v_now - k.rl_window_start >= interval '60 seconds' THEN
    v_start := v_now;
    v_count := 1;
  ELSE
    v_start := k.rl_window_start;
    v_count := k.rl_count + 1;
  END IF;

  UPDATE api_keys
     SET rl_window_start = v_start, rl_count = v_count, last_used_at = v_now
   WHERE id = k.id;

  key_id := k.id;
  user_id := k.user_id;
  scopes := k.scopes;
  retry_after := CASE WHEN v_count > p_limit
                      THEN greatest(1, ceil(60 - extract(epoch FROM v_now - v_start))::int)
                      ELSE 0 END;
  RETURN NEXT;
END;
$$;

REVOKE EXECUTE ON FUNCTION public.agent_api_authenticate(text, integer) FROM public, anon, authenticated;
GRANT  EXECUTE ON FUNCTION public.agent_api_authenticate(text, integer) TO service_role;
