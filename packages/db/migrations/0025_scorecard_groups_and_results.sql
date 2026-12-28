-- 013 design D7: the groups of scorecards, and the last result of each rule for the tenants with a trigger on it.
CREATE TABLE "catalog_rule_result" (
	"tenant_id" text NOT NULL,
	"scorecard_id" uuid NOT NULL,
	"entity_id" uuid NOT NULL,
	"failed" jsonb NOT NULL,
	"level" smallint NOT NULL,
	"basis" text NOT NULL,
	CONSTRAINT "catalog_rule_result_pk" PRIMARY KEY("tenant_id","scorecard_id","entity_id")
);
--> statement-breakpoint
ALTER TABLE "catalog_rule_result" ENABLE ROW LEVEL SECURITY;--> statement-breakpoint
CREATE TABLE "catalog_rule_result_cursor" (
	"tenant_id" text PRIMARY KEY NOT NULL,
	"last_seq" bigint NOT NULL,
	"next_at" timestamp with time zone NOT NULL
);
--> statement-breakpoint
ALTER TABLE "catalog_rule_result_cursor" ENABLE ROW LEVEL SECURITY;--> statement-breakpoint
CREATE TABLE "catalog_rule_result_walk" (
	"tenant_id" text NOT NULL,
	"scorecard_id" uuid NOT NULL,
	"scorecard_version" integer NOT NULL,
	"blueprint_version" integer NOT NULL,
	"basis" text NOT NULL,
	"reason" text,
	"position" uuid,
	"next_at" timestamp with time zone,
	CONSTRAINT "catalog_rule_result_walk_pk" PRIMARY KEY("tenant_id","scorecard_id"),
	CONSTRAINT "catalog_rule_result_walk_reason_check" CHECK ("catalog_rule_result_walk"."reason" in ('first', 'time'))
);
--> statement-breakpoint
ALTER TABLE "catalog_rule_result_walk" ENABLE ROW LEVEL SECURITY;--> statement-breakpoint
CREATE TABLE "catalog_scorecard_group" (
	"id" uuid PRIMARY KEY NOT NULL,
	"tenant_id" text NOT NULL,
	"identifier" text NOT NULL,
	"definition" jsonb NOT NULL,
	"version" integer NOT NULL,
	"created_at" timestamp with time zone NOT NULL,
	"created_by_type" text NOT NULL,
	"created_by_id" text NOT NULL,
	"updated_at" timestamp with time zone NOT NULL,
	"updated_by_type" text NOT NULL,
	"updated_by_id" text NOT NULL,
	CONSTRAINT "catalog_scorecard_group_identifier_uq" UNIQUE("tenant_id","identifier"),
	CONSTRAINT "catalog_scorecard_group_tenant_id_uq" UNIQUE("tenant_id","id"),
	CONSTRAINT "catalog_scorecard_group_identifier_check" CHECK (char_length("catalog_scorecard_group"."identifier") BETWEEN 1 AND 35),
	CONSTRAINT "catalog_scorecard_group_created_by_type_check" CHECK ("catalog_scorecard_group"."created_by_type" in ('user', 'agent', 'integration', 'system')),
	CONSTRAINT "catalog_scorecard_group_updated_by_type_check" CHECK ("catalog_scorecard_group"."updated_by_type" in ('user', 'agent', 'integration', 'system'))
);
--> statement-breakpoint
ALTER TABLE "catalog_scorecard_group" ENABLE ROW LEVEL SECURITY;--> statement-breakpoint
ALTER TABLE "catalog_change_event" DROP CONSTRAINT "catalog_change_event_resource_kind_check";--> statement-breakpoint
ALTER TABLE "catalog_scorecard" ADD COLUMN "group_id" uuid;--> statement-breakpoint
-- Before the foreign keys that need it.
ALTER TABLE "catalog_scorecard" ADD CONSTRAINT "catalog_scorecard_tenant_id_uq" UNIQUE("tenant_id","id");--> statement-breakpoint
ALTER TABLE "catalog_rule_result" ADD CONSTRAINT "catalog_rule_result_scorecard_fk" FOREIGN KEY ("tenant_id","scorecard_id") REFERENCES "public"."catalog_scorecard"("tenant_id","id") ON DELETE cascade ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "catalog_rule_result" ADD CONSTRAINT "catalog_rule_result_entity_fk" FOREIGN KEY ("tenant_id","entity_id") REFERENCES "public"."catalog_entity"("tenant_id","id") ON DELETE cascade ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "catalog_rule_result_walk" ADD CONSTRAINT "catalog_rule_result_walk_scorecard_fk" FOREIGN KEY ("tenant_id","scorecard_id") REFERENCES "public"."catalog_scorecard"("tenant_id","id") ON DELETE cascade ON UPDATE no action;--> statement-breakpoint
CREATE INDEX "catalog_rule_result_entity_idx" ON "catalog_rule_result" USING btree ("tenant_id","entity_id");--> statement-breakpoint
ALTER TABLE "catalog_scorecard" ADD CONSTRAINT "catalog_scorecard_group_fk" FOREIGN KEY ("tenant_id","group_id") REFERENCES "public"."catalog_scorecard_group"("tenant_id","id") ON DELETE cascade ON UPDATE no action;--> statement-breakpoint
CREATE INDEX "catalog_scorecard_group_idx" ON "catalog_scorecard" USING btree ("tenant_id","group_id") WHERE "catalog_scorecard"."group_id" is not null;--> statement-breakpoint
ALTER TABLE "catalog_change_event" ADD CONSTRAINT "catalog_change_event_resource_kind_check" CHECK ("catalog_change_event"."resource_kind" in ('blueprint', 'entity', 'rule_result'));--> statement-breakpoint
CREATE POLICY "tenant_isolation" ON "catalog_rule_result" AS PERMISSIVE FOR ALL TO "tayzu_app" USING ("catalog_rule_result"."tenant_id" = current_setting('app.tenant_id', true)) WITH CHECK ("catalog_rule_result"."tenant_id" = current_setting('app.tenant_id', true));--> statement-breakpoint
CREATE POLICY "tenant_isolation" ON "catalog_rule_result_cursor" AS PERMISSIVE FOR ALL TO "tayzu_app" USING ("catalog_rule_result_cursor"."tenant_id" = current_setting('app.tenant_id', true)) WITH CHECK ("catalog_rule_result_cursor"."tenant_id" = current_setting('app.tenant_id', true));--> statement-breakpoint
CREATE POLICY "tenant_isolation" ON "catalog_rule_result_walk" AS PERMISSIVE FOR ALL TO "tayzu_app" USING ("catalog_rule_result_walk"."tenant_id" = current_setting('app.tenant_id', true)) WITH CHECK ("catalog_rule_result_walk"."tenant_id" = current_setting('app.tenant_id', true));--> statement-breakpoint
CREATE POLICY "tenant_isolation" ON "catalog_scorecard_group" AS PERMISSIVE FOR ALL TO "tayzu_app" USING ("catalog_scorecard_group"."tenant_id" = current_setting('app.tenant_id', true)) WITH CHECK ("catalog_scorecard_group"."tenant_id" = current_setting('app.tenant_id', true));
--> statement-breakpoint
-- ---- catalog_scorecard_group: isolation, grants and purge
ALTER TABLE catalog_scorecard_group FORCE ROW LEVEL SECURITY;
--> statement-breakpoint
GRANT SELECT, INSERT, UPDATE, DELETE ON catalog_scorecard_group TO tayzu_app;
--> statement-breakpoint
GRANT SELECT, DELETE ON catalog_scorecard_group TO tayzu_purge;
--> statement-breakpoint
CREATE POLICY purge_due_select ON catalog_scorecard_group AS PERMISSIVE FOR SELECT TO tayzu_purge
  USING (EXISTS (
    SELECT 1 FROM tenant_deletion_marker m
     WHERE m.tenant_id = catalog_scorecard_group.tenant_id
       AND m.state = 'pending' AND m.purge_after <= now()
  ));
--> statement-breakpoint
CREATE POLICY purge_due_delete ON catalog_scorecard_group AS PERMISSIVE FOR DELETE TO tayzu_purge
  USING (EXISTS (
    SELECT 1 FROM tenant_deletion_marker m
     WHERE m.tenant_id = catalog_scorecard_group.tenant_id
       AND m.state = 'pending' AND m.purge_after <= now()
  ));
--> statement-breakpoint
-- ---- catalog_rule_result: isolation, grants and purge
ALTER TABLE catalog_rule_result FORCE ROW LEVEL SECURITY;
--> statement-breakpoint
GRANT SELECT, INSERT, UPDATE, DELETE ON catalog_rule_result TO tayzu_app;
--> statement-breakpoint
GRANT SELECT, DELETE ON catalog_rule_result TO tayzu_purge;
--> statement-breakpoint
CREATE POLICY purge_due_select ON catalog_rule_result AS PERMISSIVE FOR SELECT TO tayzu_purge
  USING (EXISTS (
    SELECT 1 FROM tenant_deletion_marker m
     WHERE m.tenant_id = catalog_rule_result.tenant_id
       AND m.state = 'pending' AND m.purge_after <= now()
  ));
--> statement-breakpoint
CREATE POLICY purge_due_delete ON catalog_rule_result AS PERMISSIVE FOR DELETE TO tayzu_purge
  USING (EXISTS (
    SELECT 1 FROM tenant_deletion_marker m
     WHERE m.tenant_id = catalog_rule_result.tenant_id
       AND m.state = 'pending' AND m.purge_after <= now()
  ));
--> statement-breakpoint
-- ---- catalog_rule_result_walk: isolation, grants and purge
ALTER TABLE catalog_rule_result_walk FORCE ROW LEVEL SECURITY;
--> statement-breakpoint
GRANT SELECT, INSERT, UPDATE, DELETE ON catalog_rule_result_walk TO tayzu_app;
--> statement-breakpoint
GRANT SELECT, DELETE ON catalog_rule_result_walk TO tayzu_purge;
--> statement-breakpoint
CREATE POLICY purge_due_select ON catalog_rule_result_walk AS PERMISSIVE FOR SELECT TO tayzu_purge
  USING (EXISTS (
    SELECT 1 FROM tenant_deletion_marker m
     WHERE m.tenant_id = catalog_rule_result_walk.tenant_id
       AND m.state = 'pending' AND m.purge_after <= now()
  ));
--> statement-breakpoint
CREATE POLICY purge_due_delete ON catalog_rule_result_walk AS PERMISSIVE FOR DELETE TO tayzu_purge
  USING (EXISTS (
    SELECT 1 FROM tenant_deletion_marker m
     WHERE m.tenant_id = catalog_rule_result_walk.tenant_id
       AND m.state = 'pending' AND m.purge_after <= now()
  ));
--> statement-breakpoint
-- ---- catalog_rule_result_cursor: isolation, grants and purge
ALTER TABLE catalog_rule_result_cursor FORCE ROW LEVEL SECURITY;
--> statement-breakpoint
GRANT SELECT, INSERT, UPDATE, DELETE ON catalog_rule_result_cursor TO tayzu_app;
--> statement-breakpoint
GRANT SELECT, DELETE ON catalog_rule_result_cursor TO tayzu_purge;
--> statement-breakpoint
CREATE POLICY purge_due_select ON catalog_rule_result_cursor AS PERMISSIVE FOR SELECT TO tayzu_purge
  USING (EXISTS (
    SELECT 1 FROM tenant_deletion_marker m
     WHERE m.tenant_id = catalog_rule_result_cursor.tenant_id
       AND m.state = 'pending' AND m.purge_after <= now()
  ));
--> statement-breakpoint
CREATE POLICY purge_due_delete ON catalog_rule_result_cursor AS PERMISSIVE FOR DELETE TO tayzu_purge
  USING (EXISTS (
    SELECT 1 FROM tenant_deletion_marker m
     WHERE m.tenant_id = catalog_rule_result_cursor.tenant_id
       AND m.state = 'pending' AND m.purge_after <= now()
  ));
--> statement-breakpoint
-- ---- tayzu_workflows: whose turn it is, and nothing of the results
GRANT SELECT ON catalog_rule_result_cursor TO tayzu_workflows;
--> statement-breakpoint
CREATE POLICY workflows_select ON catalog_rule_result_cursor AS PERMISSIVE FOR SELECT TO tayzu_workflows
  USING (true);
