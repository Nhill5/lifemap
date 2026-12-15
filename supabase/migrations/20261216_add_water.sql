-- Add (or, negative, take away) water in one statement, so the app and an
-- assistant logging at the same time can't overwrite each other's totals.
-- SECURITY INVOKER: from the app, RLS limits it to the caller's own row (and
-- the uid check below refuses anyone else's); the agent API calls it with the
-- service role and passes the caller it already authenticated.
CREATE OR REPLACE FUNCTION public.add_water(p_user uuid, p_date date, p_delta numeric)
RETURNS numeric
LANGUAGE plpgsql
SECURITY INVOKER
SET search_path = ''
AS $$
DECLARE
  v_ml numeric;
BEGIN
  IF auth.uid() IS NOT NULL AND p_user IS DISTINCT FROM auth.uid() THEN
    RAISE EXCEPTION 'not allowed' USING ERRCODE = '42501';
  END IF;
  IF p_delta IS NULL OR abs(p_delta) > 5000 THEN
    RAISE EXCEPTION 'delta must be between -5000 and 5000 ml' USING ERRCODE = '22023';
  END IF;
  INSERT INTO public.water_logs (user_id, date, ml, updated_at)
  VALUES (p_user, p_date, greatest(0, p_delta), now())
  ON CONFLICT (user_id, date)
  DO UPDATE SET ml = greatest(0, public.water_logs.ml + p_delta), updated_at = now()
  RETURNING ml INTO v_ml;
  RETURN v_ml;
END;
$$;

REVOKE ALL ON FUNCTION public.add_water(uuid, date, numeric) FROM PUBLIC, anon;
GRANT EXECUTE ON FUNCTION public.add_water(uuid, date, numeric) TO authenticated, service_role;
