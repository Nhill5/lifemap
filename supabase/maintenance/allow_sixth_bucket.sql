-- ============================================================================
-- Give ONE account a 6th bucket slot (teal), by email.
--
-- Edit the email on the line marked <<< EDIT, then run in:
--   Supabase dashboard -> SQL Editor
--
-- Requires 20261218_sixth_bucket_slot.sql. To take the slot back, set
-- max_buckets = 5 (retire the teal bucket first, or it stays as-is).
-- ============================================================================

UPDATE public.profiles p
   SET max_buckets = 6
  FROM auth.users u
 WHERE u.id = p.id
   AND lower(u.email) = lower('someone@example.com');   -- <<< EDIT

SELECT u.email, p.max_buckets
  FROM public.profiles p JOIN auth.users u ON u.id = p.id
 WHERE p.max_buckets > 5;
