-- 014 design D8: who registers, changes and deletes the entities of each blueprint.
CREATE TABLE "catalog_blueprint_permissions" (
	"tenant_id" text NOT NULL,
	"blueprint_id" uuid NOT NULL,
	"permissions" jsonb NOT NULL,
	"version" integer NOT NULL,
	"updated_at" timestamp with time zone NOT NULL,
	"updated_by_type" text NOT NULL,
	"updated_by_id" text NOT NULL,
	CONSTRAINT "catalog_blueprint_permissions_pk" PRIMARY KEY("tenant_id","blueprint_id"),
	CONSTRAINT "catalog_blueprint_permissions_updated_by_type_check" CHECK ("catalog_blueprint_permissions"."updated_by_type" in ('user', 'agent', 'integration', 'system'))
);
--> statement-breakpoint
ALTER TABLE "catalog_blueprint_permissions" ENABLE ROW LEVEL SECURITY;--> statement-breakpoint
ALTER TABLE "catalog_blueprint_permissions" ADD CONSTRAINT "catalog_blueprint_permissions_blueprint_fk" FOREIGN KEY ("tenant_id","blueprint_id") REFERENCES "public"."catalog_blueprint"("tenant_id","id") ON DELETE cascade ON UPDATE no action;--> statement-breakpoint
CREATE POLICY "tenant_isolation" ON "catalog_blueprint_permissions" AS PERMISSIVE FOR ALL TO "tayzu_app" USING ("catalog_blueprint_permissions"."tenant_id" = current_setting('app.tenant_id', true)) WITH CHECK ("catalog_blueprint_permissions"."tenant_id" = current_setting('app.tenant_id', true));
--> statement-breakpoint
-- ---- isolation, grants and purge
ALTER TABLE catalog_blueprint_permissions FORCE ROW LEVEL SECURITY;
--> statement-breakpoint
GRANT SELECT, INSERT, UPDATE, DELETE ON catalog_blueprint_permissions TO tayzu_app;
--> statement-breakpoint
GRANT SELECT, DELETE ON catalog_blueprint_permissions TO tayzu_purge;
--> statement-breakpoint
CREATE POLICY purge_due_select ON catalog_blueprint_permissions AS PERMISSIVE FOR SELECT TO tayzu_purge
  USING (EXISTS (
    SELECT 1 FROM tenant_deletion_marker m
     WHERE m.tenant_id = catalog_blueprint_permissions.tenant_id
       AND m.state = 'pending' AND m.purge_after <= now()
  ));
--> statement-breakpoint
CREATE POLICY purge_due_delete ON catalog_blueprint_permissions AS PERMISSIVE FOR DELETE TO tayzu_purge
  USING (EXISTS (
    SELECT 1 FROM tenant_deletion_marker m
     WHERE m.tenant_id = catalog_blueprint_permissions.tenant_id
       AND m.state = 'pending' AND m.purge_after <= now()
  ));
