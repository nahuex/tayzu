-- 012 design D7: the scorecards of a blueprint. The level of an entity is never stored (D2).
CREATE TABLE "catalog_scorecard" (
	"id" uuid PRIMARY KEY NOT NULL,
	"tenant_id" text NOT NULL,
	"blueprint_id" uuid NOT NULL,
	"identifier" text NOT NULL,
	"definition" jsonb NOT NULL,
	"version" integer NOT NULL,
	"created_at" timestamp with time zone NOT NULL,
	"created_by_type" text NOT NULL,
	"created_by_id" text NOT NULL,
	"updated_at" timestamp with time zone NOT NULL,
	"updated_by_type" text NOT NULL,
	"updated_by_id" text NOT NULL,
	CONSTRAINT "catalog_scorecard_identifier_uq" UNIQUE("tenant_id","blueprint_id","identifier"),
	CONSTRAINT "catalog_scorecard_identifier_check" CHECK (char_length("catalog_scorecard"."identifier") BETWEEN 1 AND 100),
	CONSTRAINT "catalog_scorecard_created_by_type_check" CHECK ("catalog_scorecard"."created_by_type" in ('user', 'agent', 'integration', 'system')),
	CONSTRAINT "catalog_scorecard_updated_by_type_check" CHECK ("catalog_scorecard"."updated_by_type" in ('user', 'agent', 'integration', 'system'))
);
--> statement-breakpoint
ALTER TABLE "catalog_scorecard" ENABLE ROW LEVEL SECURITY;--> statement-breakpoint
ALTER TABLE "catalog_scorecard" ADD CONSTRAINT "catalog_scorecard_blueprint_fk" FOREIGN KEY ("tenant_id","blueprint_id") REFERENCES "public"."catalog_blueprint"("tenant_id","id") ON DELETE cascade ON UPDATE no action;--> statement-breakpoint
CREATE POLICY "tenant_isolation" ON "catalog_scorecard" AS PERMISSIVE FOR ALL TO "tayzu_app" USING ("catalog_scorecard"."tenant_id" = current_setting('app.tenant_id', true)) WITH CHECK ("catalog_scorecard"."tenant_id" = current_setting('app.tenant_id', true));
--> statement-breakpoint
-- ---- catalog_scorecard: isolation, grants and purge
ALTER TABLE catalog_scorecard FORCE ROW LEVEL SECURITY;
--> statement-breakpoint
GRANT SELECT, INSERT, UPDATE, DELETE ON catalog_scorecard TO tayzu_app;
--> statement-breakpoint
GRANT SELECT, DELETE ON catalog_scorecard TO tayzu_purge;
--> statement-breakpoint
CREATE POLICY purge_due_select ON catalog_scorecard AS PERMISSIVE FOR SELECT TO tayzu_purge
  USING (EXISTS (
    SELECT 1 FROM tenant_deletion_marker m
     WHERE m.tenant_id = catalog_scorecard.tenant_id
       AND m.state = 'pending' AND m.purge_after <= now()
  ));
--> statement-breakpoint
CREATE POLICY purge_due_delete ON catalog_scorecard AS PERMISSIVE FOR DELETE TO tayzu_purge
  USING (EXISTS (
    SELECT 1 FROM tenant_deletion_marker m
     WHERE m.tenant_id = catalog_scorecard.tenant_id
       AND m.state = 'pending' AND m.purge_after <= now()
  ));
