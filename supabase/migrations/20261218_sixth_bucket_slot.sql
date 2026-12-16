-- ============================================================================
-- An optional 6th bucket, per account.
--
-- A bucket's color slot is its identity, and there were exactly five slots,
-- which is what capped a life at five buckets (§4). This adds:
--
--   1. a 6th slot, 'teal', to the accent_slot enum
--   2. profiles.max_buckets (5 by default, 6 allowed)
--   3. a guard so the browser can't raise its own max_buckets
--   4. a guard so a 'teal' bucket only exists on accounts allowed six
--
-- Every account stays at five unless an admin raises it with
-- supabase/maintenance/allow_sixth_bucket.sql. Onboarding still offers five.
-- ============================================================================

-- 1. The 6th slot. (ADD VALUE can't be used in the same transaction it's
--    added in, so nothing below references 'teal' as a literal enum value.)
ALTER TYPE public.accent_slot ADD VALUE IF NOT EXISTS 'teal';

-- 2. Per-account allowance.
ALTER TABLE public.profiles
  ADD COLUMN IF NOT EXISTS max_buckets smallint NOT NULL DEFAULT 5
  CHECK (max_buckets BETWEEN 5 AND 6);

-- 3. Users can update their own profile (RLS owner policy), so without this
--    they could raise their own allowance. Only server roles may change it.
CREATE OR REPLACE FUNCTION public.guard_max_buckets()
RETURNS trigger
LANGUAGE plpgsql
AS $$
BEGIN
  IF NEW.max_buckets IS DISTINCT FROM OLD.max_buckets
     AND current_user IN ('authenticated', 'anon') THEN
    RAISE EXCEPTION 'max_buckets can only be changed by an admin' USING ERRCODE = '42501';
  END IF;
  RETURN NEW;
END;
$$;

DROP TRIGGER IF EXISTS guard_max_buckets ON public.profiles;
CREATE TRIGGER guard_max_buckets
  BEFORE UPDATE ON public.profiles
  FOR EACH ROW EXECUTE FUNCTION public.guard_max_buckets();

-- 4. The teal slot is only for accounts allowed six. Slots are already unique
--    per user among active buckets (20261207_agent_api_structure.sql), so
--    this one check is what keeps everyone else at five.
CREATE OR REPLACE FUNCTION public.guard_sixth_bucket()
RETURNS trigger
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path = public
AS $$
BEGIN
  IF NEW.color::text = 'teal'
     AND COALESCE((SELECT max_buckets FROM public.profiles WHERE id = NEW.user_id), 5) < 6 THEN
    RAISE EXCEPTION 'This account has five bucket slots' USING ERRCODE = '42501';
  END IF;
  RETURN NEW;
END;
$$;

DROP TRIGGER IF EXISTS guard_sixth_bucket ON public.buckets;
CREATE TRIGGER guard_sixth_bucket
  BEFORE INSERT OR UPDATE OF color ON public.buckets
  FOR EACH ROW EXECUTE FUNCTION public.guard_sixth_bucket();
