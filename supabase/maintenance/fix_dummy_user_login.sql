-- ============================================================================
-- Fix a manually-inserted auth user so GoTrue can sign it in.
--
-- A direct INSERT into auth.users leaves these token columns NULL. GoTrue
-- scans them into non-nullable Go strings, so a password grant fails with
-- "Database error querying schema". They must be '' (empty string).
--
-- Touches only the dummy test account.
-- ============================================================================
UPDATE auth.users SET
  confirmation_token        = coalesce(confirmation_token, ''),
  recovery_token            = coalesce(recovery_token, ''),
  email_change_token_new    = coalesce(email_change_token_new, ''),
  email_change              = coalesce(email_change, ''),
  email_change_token_current= coalesce(email_change_token_current, ''),
  phone_change              = coalesce(phone_change, ''),
  phone_change_token        = coalesce(phone_change_token, ''),
  reauthentication_token    = coalesce(reauthentication_token, '')
WHERE email = 'dummy@lifemaptest.com';
