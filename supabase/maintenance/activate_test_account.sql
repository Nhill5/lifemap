-- ============================================================================
-- 1. Confirm xorixon7@gmail.com.
--    It was created by normal signup, so GoTrue built the row correctly — it is
--    only waiting on a confirmation email the rate-limited SMTP can't send.
--    Setting email_confirmed_at is all that's needed. (confirmed_at is a
--    GENERATED column and updates itself — never write to it.)
-- 2. Drop the malformed row I hand-inserted earlier.
-- ============================================================================
UPDATE auth.users
   SET email_confirmed_at = coalesce(email_confirmed_at, now())
 WHERE email = 'xorixon7@gmail.com';

DELETE FROM auth.users WHERE email = 'dummy@lifemaptest.com';

SELECT left(email,24) AS email,
       email_confirmed_at IS NOT NULL AS confirmed
  FROM auth.users
 WHERE email IN ('xorixon7@gmail.com','dummy@lifemaptest.com');
