-- Remove the hand-inserted dummy test account.
-- Every LifeMap table cascades from auth.users(id), so its rows go with it.
-- Scoped to the fake test domain — cannot touch a real account.
DELETE FROM auth.users WHERE email = 'dummy@lifemaptest.com';
