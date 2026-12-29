-- Down script for 0028 (060 design D9). It deletes the timers that have not ended: nothing happens when their
-- date comes. The dates stay in the entities.
DROP TABLE IF EXISTS "catalog_timer";
-- The table only grows, so its rows of the action 'timer_expired' stay, and are not checked again.
ALTER TABLE "catalog_change_event" DROP CONSTRAINT "catalog_change_event_action_check",
  ADD CONSTRAINT "catalog_change_event_action_check" CHECK ("action" in ('created', 'updated', 'status_updated', 'deleted')) NOT VALID;
-- Without its run, nobody knows any more who caused what a workflow wrote.
ALTER TABLE "catalog_change_event" DROP COLUMN IF EXISTS "cause";
