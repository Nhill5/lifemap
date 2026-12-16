-- Soft delete for blocks (§25.2): 'dropped' hides a block everywhere while
-- keeping it in history, so the weekly mirror can still count what was let go.

ALTER TYPE block_status ADD VALUE IF NOT EXISTS 'dropped';
