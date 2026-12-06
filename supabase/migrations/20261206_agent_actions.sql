-- ============================================================================
-- Agent activity log + Undo.
--
-- Every write the agent-api makes is recorded here with a before/after
-- snapshot of each row it touched, so Settings → Assistant activity can show
-- what an assistant did and put block/task changes back.
--
-- Only the edge function (service_role) writes rows. The owner can read their
-- own; undo goes through undo_agent_action(), which restores a whitelist of
-- columns, scoped to auth.uid(), and refuses if the row has changed since.
-- ============================================================================

CREATE TABLE IF NOT EXISTS public.agent_actions (
  id           uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  user_id      uuid NOT NULL REFERENCES auth.users(id) ON DELETE CASCADE,
  api_key_id   uuid REFERENCES public.api_keys(id) ON DELETE SET NULL,
  method       text NOT NULL,
  path         text NOT NULL,
  summary      text NOT NULL,
  target_table text,
  target_id    uuid,
  -- [{ "table": "blocks"|"tasks"|…, "id": uuid, "before": {…}|null, "after": {…} }]
  changes      jsonb NOT NULL DEFAULT '[]'::jsonb,
  undoable     boolean NOT NULL DEFAULT false,
  undone_at    timestamptz,
  created_at   timestamptz NOT NULL DEFAULT now()
);

CREATE INDEX IF NOT EXISTS idx_agent_actions_user_created
  ON public.agent_actions(user_id, created_at DESC);

ALTER TABLE public.agent_actions ENABLE ROW LEVEL SECURITY;

CREATE POLICY owner_select ON public.agent_actions
  FOR SELECT USING (user_id = auth.uid());

-- Read-only from the browser; writes are service_role (agent-api) or the RPC.
REVOKE ALL ON public.agent_actions FROM anon, authenticated;
GRANT SELECT ON public.agent_actions TO authenticated;

-- ---------------------------------------------------------------------------
-- undo_agent_action — put an assistant's block/task change back.
--
-- Walks the recorded changes newest-first. A creation (before = null) is
-- undone by dropping the row (the app never hard-deletes). An edit restores
-- a whitelist of columns from `before`. Before touching anything it checks
-- each row still looks exactly like `after`; if you've changed it in the app
-- since, it refuses rather than clobber your edit. All-or-nothing.
-- ---------------------------------------------------------------------------
CREATE OR REPLACE FUNCTION public.undo_agent_action(p_id uuid)
RETURNS text
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path = public
AS $$
DECLARE
  v_uid    uuid := auth.uid();
  v_action agent_actions%ROWTYPE;
  v_change jsonb;
  v_table  text;
  v_id     uuid;
  v_before jsonb;
  v_after  jsonb;
  v_cur    jsonb;
  v_want   jsonb;
  i        int;
BEGIN
  IF v_uid IS NULL THEN
    RAISE EXCEPTION 'Not authenticated';
  END IF;

  SELECT * INTO v_action FROM agent_actions
   WHERE id = p_id AND user_id = v_uid
   FOR UPDATE;

  IF NOT FOUND THEN
    RAISE EXCEPTION 'No assistant action % you can undo', p_id;
  END IF;
  IF v_action.undone_at IS NOT NULL THEN
    RAISE EXCEPTION 'Already undone';
  END IF;
  IF NOT v_action.undoable THEN
    RAISE EXCEPTION 'This change can''t be undone from here';
  END IF;

  -- Pass 1: every row must still match its "after" snapshot.
  FOR i IN REVERSE jsonb_array_length(v_action.changes) - 1 .. 0 LOOP
    v_change := v_action.changes -> i;
    v_table  := v_change ->> 'table';
    v_id     := (v_change ->> 'id')::uuid;
    v_after  := v_change -> 'after';

    IF v_table = 'blocks' THEN
      SELECT jsonb_build_object(
               'title', title, 'description', description, 'date', date,
               'start_time', start_time, 'end_time', end_time,
               'status', status, 'source', source, 'task_id', task_id)
        INTO v_cur FROM blocks WHERE id = v_id AND user_id = v_uid;
      v_want := jsonb_build_object(
               'title', v_after -> 'title', 'description', v_after -> 'description', 'date', v_after -> 'date',
               'start_time', v_after -> 'start_time', 'end_time', v_after -> 'end_time',
               'status', v_after -> 'status', 'source', v_after -> 'source', 'task_id', v_after -> 'task_id');
    ELSIF v_table = 'tasks' THEN
      SELECT jsonb_build_object(
               'title', title, 'status', status, 'due_date', due_date,
               'is_major', is_major, 'bucket_id', bucket_id, 'completed_at', completed_at)
        INTO v_cur FROM tasks WHERE id = v_id AND user_id = v_uid;
      v_want := jsonb_build_object(
               'title', v_after -> 'title', 'status', v_after -> 'status', 'due_date', v_after -> 'due_date',
               'is_major', v_after -> 'is_major', 'bucket_id', v_after -> 'bucket_id',
               'completed_at', v_after -> 'completed_at');
    ELSE
      RAISE EXCEPTION 'This change can''t be undone from here';
    END IF;

    IF v_cur IS NULL THEN
      RAISE EXCEPTION 'Something this changed no longer exists';
    END IF;
    -- completed_at round-trips with different precision/format; compare as instants.
    IF v_table = 'tasks' THEN
      IF (v_cur ->> 'completed_at')::timestamptz IS DISTINCT FROM (v_want ->> 'completed_at')::timestamptz THEN
        RAISE EXCEPTION 'Changed since — undo it by hand';
      END IF;
      v_cur  := v_cur  - 'completed_at';
      v_want := v_want - 'completed_at';
    END IF;
    -- times/dates compare as values, not strings ('18:00' vs '18:00:00').
    IF v_table = 'blocks' THEN
      IF (v_cur ->> 'start_time')::time IS DISTINCT FROM (v_want ->> 'start_time')::time
         OR (v_cur ->> 'end_time')::time IS DISTINCT FROM (v_want ->> 'end_time')::time
         OR (v_cur ->> 'date')::date IS DISTINCT FROM (v_want ->> 'date')::date THEN
        RAISE EXCEPTION 'Changed since — undo it by hand';
      END IF;
      v_cur  := v_cur  - 'start_time' - 'end_time' - 'date';
      v_want := v_want - 'start_time' - 'end_time' - 'date';
    END IF;
    IF v_cur IS DISTINCT FROM v_want THEN
      RAISE EXCEPTION 'Changed since — undo it by hand';
    END IF;
  END LOOP;

  -- Pass 2: put it back, newest change first.
  FOR i IN REVERSE jsonb_array_length(v_action.changes) - 1 .. 0 LOOP
    v_change := v_action.changes -> i;
    v_table  := v_change ->> 'table';
    v_id     := (v_change ->> 'id')::uuid;
    v_before := v_change -> 'before';

    IF v_before IS NULL OR v_before = 'null'::jsonb THEN
      IF v_table = 'blocks' THEN
        UPDATE blocks SET status = 'dropped' WHERE id = v_id AND user_id = v_uid;
      ELSE
        UPDATE tasks SET status = 'dropped' WHERE id = v_id AND user_id = v_uid;
      END IF;
    ELSIF v_table = 'blocks' THEN
      UPDATE blocks SET
        title       = v_before ->> 'title',
        description = v_before ->> 'description',
        date        = (v_before ->> 'date')::date,
        start_time  = (v_before ->> 'start_time')::time,
        end_time    = (v_before ->> 'end_time')::time,
        status      = (v_before ->> 'status')::block_status,
        source      = (v_before ->> 'source')::block_source,
        task_id     = (v_before ->> 'task_id')::uuid
      WHERE id = v_id AND user_id = v_uid;
    ELSE
      UPDATE tasks SET
        title        = v_before ->> 'title',
        status       = (v_before ->> 'status')::task_status,
        due_date     = (v_before ->> 'due_date')::date,
        is_major     = (v_before ->> 'is_major')::boolean,
        bucket_id    = (v_before ->> 'bucket_id')::uuid,
        completed_at = (v_before ->> 'completed_at')::timestamptz
      WHERE id = v_id AND user_id = v_uid;
    END IF;
  END LOOP;

  UPDATE agent_actions SET undone_at = now() WHERE id = p_id;
  RETURN 'Undone: ' || v_action.summary;
END;
$$;

REVOKE EXECUTE ON FUNCTION public.undo_agent_action(uuid) FROM public, anon;
GRANT  EXECUTE ON FUNCTION public.undo_agent_action(uuid) TO authenticated;
