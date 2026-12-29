-- 057 design D8: how long there is to repair a rule of a scorecard, and the exceptions that give more time.
CREATE TABLE "catalog_rule_deadline" (
	"tenant_id" text NOT NULL,
	"scorecard_id" uuid NOT NULL,
	"entity_id" uuid NOT NULL,
	"rule" text NOT NULL,
	"basis" text NOT NULL,
	"since" timestamp with time zone NOT NULL,
	"due_at" timestamp with time zone NOT NULL,
	"notice_at" timestamp with time zone,
	"told_due_at" timestamp with time zone,
	"causes" bigint[] NOT NULL,
	"more_causes" boolean NOT NULL,
	CONSTRAINT "catalog_rule_deadline_pk" PRIMARY KEY("tenant_id","scorecard_id","entity_id","rule")
);
--> statement-breakpoint
ALTER TABLE "catalog_rule_deadline" ENABLE ROW LEVEL SECURITY;--> statement-breakpoint
CREATE TABLE "catalog_rule_deadline_cursor" (
	"tenant_id" text PRIMARY KEY NOT NULL,
	"last_seq" bigint NOT NULL,
	"next_at" timestamp with time zone NOT NULL
);
--> statement-breakpoint
ALTER TABLE "catalog_rule_deadline_cursor" ENABLE ROW LEVEL SECURITY;--> statement-breakpoint
CREATE TABLE "catalog_rule_deadline_walk" (
	"tenant_id" text NOT NULL,
	"scorecard_id" uuid NOT NULL,
	"scorecard_version" integer NOT NULL,
	"blueprint_version" integer NOT NULL,
	"basis" text NOT NULL,
	"is_walking" boolean NOT NULL,
	"position" uuid,
	"next_at" timestamp with time zone,
	CONSTRAINT "catalog_rule_deadline_walk_pk" PRIMARY KEY("tenant_id","scorecard_id")
);
--> statement-breakpoint
ALTER TABLE "catalog_rule_deadline_walk" ENABLE ROW LEVEL SECURITY;--> statement-breakpoint
CREATE TABLE "catalog_rule_exception" (
	"tenant_id" text NOT NULL,
	"id" uuid NOT NULL,
	"scorecard_id" uuid NOT NULL,
	"entity_id" uuid NOT NULL,
	"rule" text NOT NULL,
	"basis" text NOT NULL,
	"reason" text NOT NULL,
	"until" timestamp with time zone NOT NULL,
	"state" text NOT NULL,
	"asked_at" timestamp with time zone NOT NULL,
	"asked_by_type" text NOT NULL,
	"asked_by_id" text NOT NULL,
	"asked_for_type" text,
	"asked_for_id" text,
	"decided_at" timestamp with time zone,
	"decided_by_type" text,
	"decided_by_id" text,
	CONSTRAINT "catalog_rule_exception_pk" PRIMARY KEY("tenant_id","id"),
	CONSTRAINT "catalog_rule_exception_state_check" CHECK ("catalog_rule_exception"."state" in ('waiting', 'approved', 'rejected', 'withdrawn', 'revoked', 'ended')),
	CONSTRAINT "catalog_rule_exception_reason_check" CHECK (char_length("catalog_rule_exception"."reason") between 1 and 1000),
	CONSTRAINT "catalog_rule_exception_asked_by_type_check" CHECK ("catalog_rule_exception"."asked_by_type" in ('user', 'agent', 'integration', 'system')),
	CONSTRAINT "catalog_rule_exception_asked_for_check" CHECK (("catalog_rule_exception"."asked_for_type" is null) = ("catalog_rule_exception"."asked_for_id" is null) and ("catalog_rule_exception"."asked_for_type" is null or "catalog_rule_exception"."asked_for_type" in ('user', 'agent', 'integration', 'system'))),
	CONSTRAINT "catalog_rule_exception_decided_check" CHECK (("catalog_rule_exception"."decided_at" is null) = ("catalog_rule_exception"."decided_by_id" is null) and ("catalog_rule_exception"."decided_at" is null) = ("catalog_rule_exception"."decided_by_type" is null) and ("catalog_rule_exception"."decided_by_type" is null or "catalog_rule_exception"."decided_by_type" = 'user') and ("catalog_rule_exception"."state" not in ('approved', 'rejected', 'revoked') or "catalog_rule_exception"."decided_at" is not null))
);
--> statement-breakpoint
ALTER TABLE "catalog_rule_exception" ENABLE ROW LEVEL SECURITY;--> statement-breakpoint
ALTER TABLE "catalog_rule_deadline" ADD CONSTRAINT "catalog_rule_deadline_scorecard_fk" FOREIGN KEY ("tenant_id","scorecard_id") REFERENCES "public"."catalog_scorecard"("tenant_id","id") ON DELETE cascade ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "catalog_rule_deadline" ADD CONSTRAINT "catalog_rule_deadline_entity_fk" FOREIGN KEY ("tenant_id","entity_id") REFERENCES "public"."catalog_entity"("tenant_id","id") ON DELETE cascade ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "catalog_rule_deadline_walk" ADD CONSTRAINT "catalog_rule_deadline_walk_scorecard_fk" FOREIGN KEY ("tenant_id","scorecard_id") REFERENCES "public"."catalog_scorecard"("tenant_id","id") ON DELETE cascade ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "catalog_rule_exception" ADD CONSTRAINT "catalog_rule_exception_scorecard_fk" FOREIGN KEY ("tenant_id","scorecard_id") REFERENCES "public"."catalog_scorecard"("tenant_id","id") ON DELETE cascade ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "catalog_rule_exception" ADD CONSTRAINT "catalog_rule_exception_entity_fk" FOREIGN KEY ("tenant_id","entity_id") REFERENCES "public"."catalog_entity"("tenant_id","id") ON DELETE cascade ON UPDATE no action;--> statement-breakpoint
CREATE INDEX "catalog_rule_deadline_entity_idx" ON "catalog_rule_deadline" USING btree ("tenant_id","entity_id");--> statement-breakpoint
CREATE INDEX "catalog_rule_deadline_due_idx" ON "catalog_rule_deadline" USING btree ("tenant_id","scorecard_id","due_at","entity_id","rule");--> statement-breakpoint
CREATE INDEX "catalog_rule_deadline_notice_idx" ON "catalog_rule_deadline" USING btree ("notice_at","tenant_id");--> statement-breakpoint
CREATE UNIQUE INDEX "catalog_rule_exception_open_key" ON "catalog_rule_exception" USING btree ("tenant_id","entity_id","scorecard_id","rule") WHERE "catalog_rule_exception"."state" in ('waiting', 'approved');--> statement-breakpoint
CREATE INDEX "catalog_rule_exception_entity_idx" ON "catalog_rule_exception" USING btree ("tenant_id","entity_id","scorecard_id");--> statement-breakpoint
CREATE INDEX "catalog_rule_exception_scorecard_idx" ON "catalog_rule_exception" USING btree ("tenant_id","scorecard_id","asked_at","id");--> statement-breakpoint
CREATE INDEX "catalog_rule_exception_waiting_idx" ON "catalog_rule_exception" USING btree ("tenant_id","asked_by_id") WHERE "catalog_rule_exception"."state" = 'waiting';--> statement-breakpoint
CREATE POLICY "tenant_isolation" ON "catalog_rule_deadline" AS PERMISSIVE FOR ALL TO "tayzu_app" USING ("catalog_rule_deadline"."tenant_id" = current_setting('app.tenant_id', true)) WITH CHECK ("catalog_rule_deadline"."tenant_id" = current_setting('app.tenant_id', true));--> statement-breakpoint
CREATE POLICY "tenant_isolation" ON "catalog_rule_deadline_cursor" AS PERMISSIVE FOR ALL TO "tayzu_app" USING ("catalog_rule_deadline_cursor"."tenant_id" = current_setting('app.tenant_id', true)) WITH CHECK ("catalog_rule_deadline_cursor"."tenant_id" = current_setting('app.tenant_id', true));--> statement-breakpoint
CREATE POLICY "tenant_isolation" ON "catalog_rule_deadline_walk" AS PERMISSIVE FOR ALL TO "tayzu_app" USING ("catalog_rule_deadline_walk"."tenant_id" = current_setting('app.tenant_id', true)) WITH CHECK ("catalog_rule_deadline_walk"."tenant_id" = current_setting('app.tenant_id', true));--> statement-breakpoint
CREATE POLICY "tenant_isolation" ON "catalog_rule_exception" AS PERMISSIVE FOR ALL TO "tayzu_app" USING ("catalog_rule_exception"."tenant_id" = current_setting('app.tenant_id', true)) WITH CHECK ("catalog_rule_exception"."tenant_id" = current_setting('app.tenant_id', true));
--> statement-breakpoint
-- ---- catalog_rule_deadline: isolation, grants and purge
ALTER TABLE catalog_rule_deadline FORCE ROW LEVEL SECURITY;
--> statement-breakpoint
GRANT SELECT, INSERT, UPDATE, DELETE ON catalog_rule_deadline TO tayzu_app;
--> statement-breakpoint
GRANT SELECT, DELETE ON catalog_rule_deadline TO tayzu_purge;
--> statement-breakpoint
CREATE POLICY purge_due_select ON catalog_rule_deadline AS PERMISSIVE FOR SELECT TO tayzu_purge
  USING (EXISTS (
    SELECT 1 FROM tenant_deletion_marker m
     WHERE m.tenant_id = catalog_rule_deadline.tenant_id
       AND m.state = 'pending' AND m.purge_after <= now()
  ));
--> statement-breakpoint
CREATE POLICY purge_due_delete ON catalog_rule_deadline AS PERMISSIVE FOR DELETE TO tayzu_purge
  USING (EXISTS (
    SELECT 1 FROM tenant_deletion_marker m
     WHERE m.tenant_id = catalog_rule_deadline.tenant_id
       AND m.state = 'pending' AND m.purge_after <= now()
  ));
--> statement-breakpoint
-- ---- catalog_rule_deadline_cursor: isolation, grants and purge
ALTER TABLE catalog_rule_deadline_cursor FORCE ROW LEVEL SECURITY;
--> statement-breakpoint
GRANT SELECT, INSERT, UPDATE, DELETE ON catalog_rule_deadline_cursor TO tayzu_app;
--> statement-breakpoint
GRANT SELECT, DELETE ON catalog_rule_deadline_cursor TO tayzu_purge;
--> statement-breakpoint
CREATE POLICY purge_due_select ON catalog_rule_deadline_cursor AS PERMISSIVE FOR SELECT TO tayzu_purge
  USING (EXISTS (
    SELECT 1 FROM tenant_deletion_marker m
     WHERE m.tenant_id = catalog_rule_deadline_cursor.tenant_id
       AND m.state = 'pending' AND m.purge_after <= now()
  ));
--> statement-breakpoint
CREATE POLICY purge_due_delete ON catalog_rule_deadline_cursor AS PERMISSIVE FOR DELETE TO tayzu_purge
  USING (EXISTS (
    SELECT 1 FROM tenant_deletion_marker m
     WHERE m.tenant_id = catalog_rule_deadline_cursor.tenant_id
       AND m.state = 'pending' AND m.purge_after <= now()
  ));
--> statement-breakpoint
-- ---- catalog_rule_deadline_walk: isolation, grants and purge
ALTER TABLE catalog_rule_deadline_walk FORCE ROW LEVEL SECURITY;
--> statement-breakpoint
GRANT SELECT, INSERT, UPDATE, DELETE ON catalog_rule_deadline_walk TO tayzu_app;
--> statement-breakpoint
GRANT SELECT, DELETE ON catalog_rule_deadline_walk TO tayzu_purge;
--> statement-breakpoint
CREATE POLICY purge_due_select ON catalog_rule_deadline_walk AS PERMISSIVE FOR SELECT TO tayzu_purge
  USING (EXISTS (
    SELECT 1 FROM tenant_deletion_marker m
     WHERE m.tenant_id = catalog_rule_deadline_walk.tenant_id
       AND m.state = 'pending' AND m.purge_after <= now()
  ));
--> statement-breakpoint
CREATE POLICY purge_due_delete ON catalog_rule_deadline_walk AS PERMISSIVE FOR DELETE TO tayzu_purge
  USING (EXISTS (
    SELECT 1 FROM tenant_deletion_marker m
     WHERE m.tenant_id = catalog_rule_deadline_walk.tenant_id
       AND m.state = 'pending' AND m.purge_after <= now()
  ));
--> statement-breakpoint
-- ---- catalog_rule_exception: isolation, grants and purge
ALTER TABLE catalog_rule_exception FORCE ROW LEVEL SECURITY;
--> statement-breakpoint
GRANT SELECT, INSERT, UPDATE, DELETE ON catalog_rule_exception TO tayzu_app;
--> statement-breakpoint
GRANT SELECT, DELETE ON catalog_rule_exception TO tayzu_purge;
--> statement-breakpoint
CREATE POLICY purge_due_select ON catalog_rule_exception AS PERMISSIVE FOR SELECT TO tayzu_purge
  USING (EXISTS (
    SELECT 1 FROM tenant_deletion_marker m
     WHERE m.tenant_id = catalog_rule_exception.tenant_id
       AND m.state = 'pending' AND m.purge_after <= now()
  ));
--> statement-breakpoint
CREATE POLICY purge_due_delete ON catalog_rule_exception AS PERMISSIVE FOR DELETE TO tayzu_purge
  USING (EXISTS (
    SELECT 1 FROM tenant_deletion_marker m
     WHERE m.tenant_id = catalog_rule_exception.tenant_id
       AND m.state = 'pending' AND m.purge_after <= now()
  ));
--> statement-breakpoint
-- ---- tayzu_workflows: whose turn it is, and neither the entity nor the rule
GRANT SELECT (tenant_id, last_seq, next_at) ON catalog_rule_deadline_cursor TO tayzu_workflows;
--> statement-breakpoint
GRANT SELECT (tenant_id, notice_at) ON catalog_rule_deadline TO tayzu_workflows;
--> statement-breakpoint
CREATE POLICY workflows_select ON catalog_rule_deadline_cursor AS PERMISSIVE FOR SELECT TO tayzu_workflows
  USING (true);
--> statement-breakpoint
CREATE POLICY workflows_select ON catalog_rule_deadline AS PERMISSIVE FOR SELECT TO tayzu_workflows
  USING (true);
