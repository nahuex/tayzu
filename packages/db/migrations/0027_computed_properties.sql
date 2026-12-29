-- 011 design D8: the mirrors, the calculations and the aggregations of a blueprint, and what the calculations gave.
CREATE TABLE "catalog_calculation_cursor" (
	"tenant_id" text PRIMARY KEY NOT NULL,
	"last_seq" bigint NOT NULL,
	"passes" jsonb NOT NULL,
	"next_at" timestamp with time zone NOT NULL
);
--> statement-breakpoint
ALTER TABLE "catalog_calculation_cursor" ENABLE ROW LEVEL SECURITY;--> statement-breakpoint
CREATE TABLE "catalog_entity_calculation" (
	"tenant_id" text NOT NULL,
	"entity_id" uuid NOT NULL,
	"entity_version" integer NOT NULL,
	"basis" text NOT NULL,
	"results" jsonb NOT NULL,
	"computed_at" timestamp with time zone NOT NULL,
	CONSTRAINT "catalog_entity_calculation_pk" PRIMARY KEY("tenant_id","entity_id")
);
--> statement-breakpoint
ALTER TABLE "catalog_entity_calculation" ENABLE ROW LEVEL SECURITY;--> statement-breakpoint
ALTER TABLE "catalog_blueprint" ADD COLUMN "computed" jsonb;--> statement-breakpoint
ALTER TABLE "catalog_entity_calculation" ADD CONSTRAINT "catalog_entity_calculation_entity_fk" FOREIGN KEY ("tenant_id","entity_id") REFERENCES "public"."catalog_entity"("tenant_id","id") ON DELETE cascade ON UPDATE no action;--> statement-breakpoint
CREATE POLICY "tenant_isolation" ON "catalog_calculation_cursor" AS PERMISSIVE FOR ALL TO "tayzu_app" USING ("catalog_calculation_cursor"."tenant_id" = current_setting('app.tenant_id', true)) WITH CHECK ("catalog_calculation_cursor"."tenant_id" = current_setting('app.tenant_id', true));--> statement-breakpoint
CREATE POLICY "tenant_isolation" ON "catalog_entity_calculation" AS PERMISSIVE FOR ALL TO "tayzu_app" USING ("catalog_entity_calculation"."tenant_id" = current_setting('app.tenant_id', true)) WITH CHECK ("catalog_entity_calculation"."tenant_id" = current_setting('app.tenant_id', true));
--> statement-breakpoint
-- ---- catalog_entity_calculation: isolation, grants and purge
ALTER TABLE catalog_entity_calculation FORCE ROW LEVEL SECURITY;
--> statement-breakpoint
GRANT SELECT, INSERT, UPDATE, DELETE ON catalog_entity_calculation TO tayzu_app;
--> statement-breakpoint
GRANT SELECT, DELETE ON catalog_entity_calculation TO tayzu_purge;
--> statement-breakpoint
CREATE POLICY purge_due_select ON catalog_entity_calculation AS PERMISSIVE FOR SELECT TO tayzu_purge
  USING (EXISTS (
    SELECT 1 FROM tenant_deletion_marker m
     WHERE m.tenant_id = catalog_entity_calculation.tenant_id
       AND m.state = 'pending' AND m.purge_after <= now()
  ));
--> statement-breakpoint
CREATE POLICY purge_due_delete ON catalog_entity_calculation AS PERMISSIVE FOR DELETE TO tayzu_purge
  USING (EXISTS (
    SELECT 1 FROM tenant_deletion_marker m
     WHERE m.tenant_id = catalog_entity_calculation.tenant_id
       AND m.state = 'pending' AND m.purge_after <= now()
  ));
--> statement-breakpoint
-- ---- catalog_calculation_cursor: isolation, grants and purge
ALTER TABLE catalog_calculation_cursor FORCE ROW LEVEL SECURITY;
--> statement-breakpoint
GRANT SELECT, INSERT, UPDATE, DELETE ON catalog_calculation_cursor TO tayzu_app;
--> statement-breakpoint
GRANT SELECT, DELETE ON catalog_calculation_cursor TO tayzu_purge;
--> statement-breakpoint
CREATE POLICY purge_due_select ON catalog_calculation_cursor AS PERMISSIVE FOR SELECT TO tayzu_purge
  USING (EXISTS (
    SELECT 1 FROM tenant_deletion_marker m
     WHERE m.tenant_id = catalog_calculation_cursor.tenant_id
       AND m.state = 'pending' AND m.purge_after <= now()
  ));
--> statement-breakpoint
CREATE POLICY purge_due_delete ON catalog_calculation_cursor AS PERMISSIVE FOR DELETE TO tayzu_purge
  USING (EXISTS (
    SELECT 1 FROM tenant_deletion_marker m
     WHERE m.tenant_id = catalog_calculation_cursor.tenant_id
       AND m.state = 'pending' AND m.purge_after <= now()
  ));
--> statement-breakpoint
-- ---- tayzu_workflows: whose turn it is, and nothing of the values
GRANT SELECT ON catalog_calculation_cursor TO tayzu_workflows;
--> statement-breakpoint
CREATE POLICY workflows_select ON catalog_calculation_cursor AS PERMISSIVE FOR SELECT TO tayzu_workflows
  USING (true);
