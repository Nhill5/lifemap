-- Major tasks (§25.3): the Week view shows only tasks flagged is_major, so a
-- week reads as intentions rather than every scheduled block.

ALTER TABLE tasks ADD COLUMN IF NOT EXISTS is_major boolean NOT NULL DEFAULT false;
