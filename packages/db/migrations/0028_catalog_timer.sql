-- 060 design D9: the timers of the entities that have not ended, and the change that says that one did.
CREATE TABLE "catalog_timer" (
	"tenant_id" text NOT NULL,
	"entity_id" uuid NOT NULL,
	"property" text NOT NULL,
	"ends_at" timestamp with time zone,
	"set_seq" bigint NOT NULL,
	CONSTRAINT "catalog_timer_pk" PRIMARY KEY("tenant_id","entity_id","property")
);
--> statement-breakpoint
ALTER TABLE "catalog_timer" ENABLE ROW LEVEL SECURITY;--> statement-breakpoint
ALTER TABLE "catalog_change_event" DROP CONSTRAINT "catalog_change_event_action_check";--> statement-breakpoint
ALTER TABLE "catalog_change_event" ADD COLUMN "cause" jsonb;--> statement-breakpoint
ALTER TABLE "catalog_timer" ADD CONSTRAINT "catalog_timer_entity_fk" FOREIGN KEY ("tenant_id","entity_id") REFERENCES "public"."catalog_entity"("tenant_id","id") ON DELETE cascade ON UPDATE no action;--> statement-breakpoint
CREATE INDEX "catalog_timer_ends_idx" ON "catalog_timer" USING btree ("ends_at","tenant_id");--> statement-breakpoint
ALTER TABLE "catalog_change_event" ADD CONSTRAINT "catalog_change_event_action_check" CHECK ("catalog_change_event"."action" in ('created', 'updated', 'status_updated', 'deleted', 'timer_expired'));--> statement-breakpoint
CREATE POLICY "tenant_isolation" ON "catalog_timer" AS PERMISSIVE FOR ALL TO "tayzu_app" USING ("catalog_timer"."tenant_id" = current_setting('app.tenant_id', true)) WITH CHECK ("catalog_timer"."tenant_id" = current_setting('app.tenant_id', true));
--> statement-breakpoint
-- ---- catalog_timer: isolation, grants and purge
ALTER TABLE catalog_timer FORCE ROW LEVEL SECURITY;
--> statement-breakpoint
GRANT SELECT, INSERT, UPDATE, DELETE ON catalog_timer TO tayzu_app;
--> statement-breakpoint
GRANT SELECT, DELETE ON catalog_timer TO tayzu_purge;
--> statement-breakpoint
CREATE POLICY purge_due_select ON catalog_timer AS PERMISSIVE FOR SELECT TO tayzu_purge
  USING (EXISTS (
    SELECT 1 FROM tenant_deletion_marker m
     WHERE m.tenant_id = catalog_timer.tenant_id
       AND m.state = 'pending' AND m.purge_after <= now()
  ));
--> statement-breakpoint
CREATE POLICY purge_due_delete ON catalog_timer AS PERMISSIVE FOR DELETE TO tayzu_purge
  USING (EXISTS (
    SELECT 1 FROM tenant_deletion_marker m
     WHERE m.tenant_id = catalog_timer.tenant_id
       AND m.state = 'pending' AND m.purge_after <= now()
  ));
--> statement-breakpoint
-- ---- tayzu_workflows: whose turn it is, and neither the entity nor the property
GRANT SELECT (tenant_id, ends_at) ON catalog_timer TO tayzu_workflows;
--> statement-breakpoint
CREATE POLICY workflows_select ON catalog_timer AS PERMISSIVE FOR SELECT TO tayzu_workflows
  USING (true);
