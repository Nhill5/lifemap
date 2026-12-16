-- ============================================================================
-- delete_my_account(): self-serve "right to be forgotten" (§22b).
--
-- A signed-in user can delete their own account and every row they own,
-- straight from Settings → Your data. No admin or support ticket needed.
--
-- HOW IT WORKS
--   The browser can't delete from auth.users (only the service role can), so
--   this SECURITY DEFINER function does it on the user's behalf. It deletes
--   exactly one row: the caller's own, identified by auth.uid(). There is no
--   argument, so it can't be pointed at anyone else.
--
--   Deleting the auth.users row cascades through every user-owned table
--   (all of them FK user_id → auth.users ON DELETE CASCADE). The workout
--   tree is cleared first by the on_auth_user_deleted trigger from
--   20260911_user_delete_unblock.sql, so the cascade never hits a RESTRICT.
--
-- WHO CAN CALL IT
--   authenticated only. anon and public are revoked, so a request without a
--   valid session gets "permission denied" before the body ever runs.
--
-- IRREVERSIBLE. The UI makes the user type DELETE before calling it.
-- ============================================================================

CREATE OR REPLACE FUNCTION public.delete_my_account()
RETURNS void
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path = public
AS $$
DECLARE
  uid uuid := auth.uid();
BEGIN
  IF uid IS NULL THEN
    RAISE EXCEPTION 'Not signed in' USING ERRCODE = '42501';
  END IF;

  DELETE FROM auth.users WHERE id = uid;
END;
$$;

REVOKE ALL ON FUNCTION public.delete_my_account() FROM PUBLIC, anon;
GRANT EXECUTE ON FUNCTION public.delete_my_account() TO authenticated;
