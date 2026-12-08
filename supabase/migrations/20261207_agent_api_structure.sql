-- ============================================================================
-- Agent API: buckets, goals and sub-goals — the database side.
--
-- 1. One active bucket per colour slot, enforced. The app always obeyed this
--    (a slot IS a bucket's identity, and there are five, which is what caps a
--    life at five buckets), but nothing stopped two concurrent creates from
--    doubling a slot. Live data had no conflicts when this was added.
--
-- 2. undo_agent_action() generalised from blocks/tasks to the structure
--    tables. Same name and signature, so Settings → Assistant activity → Undo
--    keeps working. Each recorded change is {table, id, before, after}:
--      edit     (before + after) → restore a whitelist of columns from before
--      created  (before = null)  → soft-remove: blocks/tasks dropped, buckets
--                                  archived, goals/sub-goals abandoned
--      deleted  (after = null)   → re-insert the exact row (only future planned
--                                  recurring blocks are ever deleted, mirroring
--                                  the app's clearFutureOccurrences)
--    Before touching anything, every row must still match its "after" (and a
--    deleted row must still be gone) — otherwise it refuses rather than
--    clobber a change you made in the app since. All-or-nothing.
-- ============================================================================

CREATE UNIQUE INDEX IF NOT EXISTS one_active_bucket_per_slot
  ON public.buckets(user_id, color) WHERE archived_at IS NULL;

-- Columns Undo may restore, per table. NULL = not undoable.
CREATE OR REPLACE FUNCTION public.agent_undo_columns(p_table text)
RETURNS text[]
LANGUAGE sql
IMMUTABLE
SET search_path = public
AS $$
  SELECT CASE p_table
    WHEN 'blocks'      THEN ARRAY['title','description','date','start_time','end_time','status','source','task_id']
    WHEN 'tasks'       THEN ARRAY['title','status','due_date','is_major','bucket_id','completed_at']
    WHEN 'buckets'     THEN ARRAY['name','archived_at']
    WHEN 'chief_goals' THEN ARRAY['title','target_value','target_unit','baseline_value','deadline','status','is_primary']
    WHEN 'sub_goals'   THEN ARRAY['title','type','cadence_per_week','daily_target','target_unit','recurrence_days',
                                  'recurrence_time','recurrence_duration_min','chief_goal_id','status']
  END
$$;
REVOKE EXECUTE ON FUNCTION public.agent_undo_columns(text) FROM public, anon, authenticated;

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
  v_cols   text[];
  v_set    text[];
  v_col    text;
  v_exists boolean;
  i        int;
BEGIN
  IF v_uid IS NULL THEN
    RAISE EXCEPTION 'Not authenticated';
  END IF;

  SELECT * INTO v_action FROM agent_actions WHERE id = p_id AND user_id = v_uid FOR UPDATE;
  IF NOT FOUND THEN
    RAISE EXCEPTION 'No assistant action % you can undo', p_id;
  END IF;
  IF v_action.undone_at IS NOT NULL THEN
    RAISE EXCEPTION 'Already undone';
  END IF;
  IF NOT v_action.undoable THEN
    RAISE EXCEPTION 'This change can''t be undone from here';
  END IF;

  -- Pass 1: everything must still look the way the assistant left it.
  FOR i IN REVERSE jsonb_array_length(v_action.changes) - 1 .. 0 LOOP
    v_change := v_action.changes -> i;
    v_table  := v_change ->> 'table';
    v_id     := (v_change ->> 'id')::uuid;
    v_before := NULLIF(v_change -> 'before', 'null'::jsonb);
    v_after  := NULLIF(v_change -> 'after', 'null'::jsonb);
    v_cols   := agent_undo_columns(v_table);

    IF v_cols IS NULL THEN
      RAISE EXCEPTION 'This change can''t be undone from here';
    END IF;

    IF v_after IS NULL THEN
      -- A deleted row must still be gone, and must have been the caller's.
      IF v_before IS NULL OR (v_before ->> 'user_id')::uuid IS DISTINCT FROM v_uid THEN
        RAISE EXCEPTION 'This change can''t be undone from here';
      END IF;
      EXECUTE format('SELECT EXISTS (SELECT 1 FROM %I WHERE id = $1)', v_table) INTO v_exists USING v_id;
      IF v_exists THEN
        RAISE EXCEPTION 'Changed since — undo it by hand';
      END IF;
      CONTINUE;
    END IF;

    EXECUTE format('SELECT to_jsonb(t) FROM %I t WHERE id = $1 AND user_id = $2', v_table)
      INTO v_cur USING v_id, v_uid;
    IF v_cur IS NULL THEN
      RAISE EXCEPTION 'Something this changed no longer exists';
    END IF;
    FOREACH v_col IN ARRAY v_cols LOOP
      IF v_after ? v_col AND (v_cur -> v_col) IS DISTINCT FROM (v_after -> v_col) THEN
        RAISE EXCEPTION 'Changed since — undo it by hand';
      END IF;
    END LOOP;

    -- Un-archiving a bucket needs its colour slot free again.
    IF v_table = 'buckets' AND v_before IS NOT NULL
       AND (v_before -> 'archived_at') = 'null'::jsonb AND (v_cur -> 'archived_at') <> 'null'::jsonb
       AND EXISTS (SELECT 1 FROM buckets b WHERE b.user_id = v_uid AND b.archived_at IS NULL
                     AND b.color = (v_cur ->> 'color')::accent_slot AND b.id <> v_id) THEN
      RAISE EXCEPTION 'That bucket''s colour is in use again — archive the other bucket first';
    END IF;
  END LOOP;

  -- Pass 2: put it back, newest change first.
  FOR i IN REVERSE jsonb_array_length(v_action.changes) - 1 .. 0 LOOP
    v_change := v_action.changes -> i;
    v_table  := v_change ->> 'table';
    v_id     := (v_change ->> 'id')::uuid;
    v_before := NULLIF(v_change -> 'before', 'null'::jsonb);
    v_after  := NULLIF(v_change -> 'after', 'null'::jsonb);
    v_cols   := agent_undo_columns(v_table);

    IF v_after IS NULL THEN
      EXECUTE format('INSERT INTO %I SELECT * FROM jsonb_populate_record(NULL::%I, $1)', v_table, v_table)
        USING v_before;

    ELSIF v_before IS NULL THEN
      CASE v_table
        WHEN 'blocks', 'tasks' THEN
          EXECUTE format('UPDATE %I SET status = ''dropped'' WHERE id = $1 AND user_id = $2', v_table) USING v_id, v_uid;
        WHEN 'buckets' THEN
          UPDATE buckets SET archived_at = now() WHERE id = v_id AND user_id = v_uid;
        WHEN 'chief_goals' THEN
          UPDATE chief_goals SET status = 'abandoned', is_primary = false WHERE id = v_id AND user_id = v_uid;
        WHEN 'sub_goals' THEN
          UPDATE sub_goals SET status = 'abandoned' WHERE id = v_id AND user_id = v_uid;
      END CASE;

    ELSE
      v_set := ARRAY(SELECT c FROM unnest(v_cols) c WHERE v_before ? c);
      IF array_length(v_set, 1) > 0 THEN
        EXECUTE format(
          'UPDATE %I SET (%s) = (SELECT %s FROM jsonb_populate_record(NULL::%I, $1)) WHERE id = $2 AND user_id = $3',
          v_table,
          (SELECT string_agg(quote_ident(c), ', ') FROM unnest(v_set) c),
          (SELECT string_agg(quote_ident(c), ', ') FROM unnest(v_set) c),
          v_table)
          USING v_before, v_id, v_uid;
      END IF;
    END IF;
  END LOOP;

  UPDATE agent_actions SET undone_at = now() WHERE id = p_id;
  RETURN 'Undone: ' || v_action.summary;
END;
$$;

REVOKE EXECUTE ON FUNCTION public.undo_agent_action(uuid) FROM public, anon;
GRANT  EXECUTE ON FUNCTION public.undo_agent_action(uuid) TO authenticated;
