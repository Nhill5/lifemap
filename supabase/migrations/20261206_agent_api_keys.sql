-- ============================================================================
-- Agent API keys — the bearer credential an assistant (Muse, Claude, …) holds
-- to read and act on LifeMap through the agent-api edge function.
--
-- The plaintext key is shown to the owner exactly once, at creation. Only its
-- sha256 is stored, and even that never reaches the browser: authenticated
-- callers get a column-level SELECT grant that leaves key_hash out, so not even
-- `select=key_hash` on your own row works. The edge function (service_role)
-- is the only reader of the hash.
--
-- The browser has no INSERT/UPDATE/DELETE on the table. Keys are made by
-- create_api_key() and retired by revoke_api_key(); revocation is one-way —
-- with no UPDATE grant there is no way to clear revoked_at and revive a key.
-- ============================================================================

CREATE TABLE IF NOT EXISTS public.api_keys (
  id           uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  user_id      uuid NOT NULL REFERENCES auth.users(id) ON DELETE CASCADE,
  name         text NOT NULL CHECK (char_length(btrim(name)) BETWEEN 1 AND 60),
  -- 'lm_live_' + the first 8 random chars: enough to tell keys apart in the UI.
  prefix       text NOT NULL,
  key_hash     text NOT NULL UNIQUE,          -- sha256(key), lowercase hex
  scopes       text[] NOT NULL DEFAULT '{read}'
               CHECK (cardinality(scopes) > 0 AND scopes <@ ARRAY['read','write']),
  last_used_at timestamptz,
  created_at   timestamptz NOT NULL DEFAULT now(),
  revoked_at   timestamptz
);

CREATE INDEX IF NOT EXISTS idx_api_keys_user_active
  ON public.api_keys(user_id) WHERE revoked_at IS NULL;

ALTER TABLE public.api_keys ENABLE ROW LEVEL SECURITY;

CREATE POLICY owner_select ON public.api_keys
  FOR SELECT USING (user_id = auth.uid());

-- Privilege layer: read-only, and never the hash.
REVOKE ALL ON public.api_keys FROM anon, authenticated;
GRANT SELECT (id, user_id, name, prefix, scopes, last_used_at, created_at, revoked_at)
  ON public.api_keys TO authenticated;

-- ---------------------------------------------------------------------------
-- create_api_key — mint a key for the caller, return the plaintext ONCE.
-- SECURITY DEFINER because the caller has no INSERT grant; scoped to auth.uid().
-- ---------------------------------------------------------------------------
CREATE OR REPLACE FUNCTION public.create_api_key(p_name text, p_scopes text[] DEFAULT ARRAY['read'])
RETURNS text
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path = public
AS $$
DECLARE
  v_uid  uuid := auth.uid();
  v_name text := btrim(coalesce(p_name, ''));
  v_key  text;
BEGIN
  IF v_uid IS NULL THEN
    RAISE EXCEPTION 'Not authenticated';
  END IF;

  IF char_length(v_name) NOT BETWEEN 1 AND 60 THEN
    RAISE EXCEPTION 'Name must be 1-60 characters';
  END IF;

  IF p_scopes IS NULL OR cardinality(p_scopes) = 0
     OR NOT (p_scopes <@ ARRAY['read','write']) THEN
    RAISE EXCEPTION 'Scopes must be read and/or write';
  END IF;

  IF (SELECT count(*) FROM api_keys WHERE user_id = v_uid AND revoked_at IS NULL) >= 10 THEN
    RAISE EXCEPTION 'You already have 10 active keys — revoke one first';
  END IF;

  -- 32 random bytes → base64url, no padding (43 chars).
  v_key := 'lm_live_' || rtrim(translate(encode(extensions.gen_random_bytes(32), 'base64'), E'+/\n', '-_'), '=');

  INSERT INTO api_keys (user_id, name, prefix, key_hash, scopes)
  VALUES (
    v_uid,
    v_name,
    left(v_key, 16),
    encode(extensions.digest(v_key, 'sha256'), 'hex'),
    (SELECT array_agg(DISTINCT s ORDER BY s) FROM unnest(p_scopes) s)
  );

  RETURN v_key;
END;
$$;

-- ---------------------------------------------------------------------------
-- revoke_api_key — one-way. Raises if the key isn't the caller's or is
-- already revoked, so a stale UI can't silently "succeed".
-- ---------------------------------------------------------------------------
CREATE OR REPLACE FUNCTION public.revoke_api_key(p_id uuid)
RETURNS void
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path = public
AS $$
BEGIN
  IF auth.uid() IS NULL THEN
    RAISE EXCEPTION 'Not authenticated';
  END IF;

  UPDATE api_keys
     SET revoked_at = now()
   WHERE id = p_id AND user_id = auth.uid() AND revoked_at IS NULL;

  IF NOT FOUND THEN
    RAISE EXCEPTION 'No active key % you can revoke', p_id;
  END IF;
END;
$$;

REVOKE EXECUTE ON FUNCTION public.create_api_key(text, text[]) FROM public, anon;
REVOKE EXECUTE ON FUNCTION public.revoke_api_key(uuid)         FROM public, anon;
GRANT  EXECUTE ON FUNCTION public.create_api_key(text, text[]) TO authenticated;
GRANT  EXECUTE ON FUNCTION public.revoke_api_key(uuid)         TO authenticated;
