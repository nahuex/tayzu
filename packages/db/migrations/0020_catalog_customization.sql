-- 047 design D4: at most one page layout per blueprint.
CREATE TABLE "catalog_blueprint_layout" (
  "tenant_id" text NOT NULL,
  "blueprint_id" uuid NOT NULL,
  "layout" jsonb NOT NULL,
  "version" integer NOT NULL,
  "updated_at" timestamp with time zone NOT NULL,
  "updated_by_type" text NOT NULL,
  "updated_by_id" text NOT NULL,
  CONSTRAINT "catalog_blueprint_layout_pk" PRIMARY KEY ("tenant_id", "blueprint_id"),
  CONSTRAINT "catalog_blueprint_layout_blueprint_fk" FOREIGN KEY ("tenant_id", "blueprint_id")
    REFERENCES "catalog_blueprint" ("tenant_id", "id") ON DELETE CASCADE,
  CONSTRAINT "catalog_blueprint_layout_updated_by_type_check" CHECK ("updated_by_type" in ('user', 'agent', 'integration', 'system'))
);
--> statement-breakpoint
-- 047 design D5: a view with no owner is shared with the tenant.
CREATE TABLE "catalog_saved_view" (
  "id" uuid PRIMARY KEY NOT NULL,
  "tenant_id" text NOT NULL,
  "blueprint_id" uuid NOT NULL,
  "owner_type" text,
  "owner_id" text,
  "name" text NOT NULL,
  "config" jsonb NOT NULL,
  "version" integer NOT NULL,
  "created_at" timestamp with time zone NOT NULL,
  "created_by_type" text NOT NULL,
  "created_by_id" text NOT NULL,
  "updated_at" timestamp with time zone NOT NULL,
  "updated_by_type" text NOT NULL,
  "updated_by_id" text NOT NULL,
  -- Also the index of every list: tenant, blueprint, then owner.
  CONSTRAINT "catalog_saved_view_name_uq" UNIQUE NULLS NOT DISTINCT
    ("tenant_id", "blueprint_id", "owner_type", "owner_id", "name"),
  CONSTRAINT "catalog_saved_view_blueprint_fk" FOREIGN KEY ("tenant_id", "blueprint_id")
    REFERENCES "catalog_blueprint" ("tenant_id", "id") ON DELETE CASCADE,
  CONSTRAINT "catalog_saved_view_owner_check" CHECK (("owner_type" IS NULL) = ("owner_id" IS NULL)),
  CONSTRAINT "catalog_saved_view_owner_type_check" CHECK ("owner_type" in ('user', 'agent', 'integration', 'system')),
  CONSTRAINT "catalog_saved_view_name_check" CHECK (char_length("name") BETWEEN 1 AND 80),
  CONSTRAINT "catalog_saved_view_created_by_type_check" CHECK ("created_by_type" in ('user', 'agent', 'integration', 'system')),
  CONSTRAINT "catalog_saved_view_updated_by_type_check" CHECK ("updated_by_type" in ('user', 'agent', 'integration', 'system'))
);
--> statement-breakpoint
-- 047 design D6: at most one appearance per tenant.
CREATE TABLE "catalog_organization_appearance" (
  "tenant_id" text PRIMARY KEY NOT NULL,
  "display_name" text,
  "icon" text,
  "banner" jsonb,
  "version" integer NOT NULL,
  "updated_at" timestamp with time zone NOT NULL,
  "updated_by_type" text NOT NULL,
  "updated_by_id" text NOT NULL,
  CONSTRAINT "catalog_organization_appearance_display_name_check"
    CHECK (char_length("display_name") BETWEEN 1 AND 64),
  CONSTRAINT "catalog_organization_appearance_icon_check" CHECK (char_length("icon") BETWEEN 1 AND 64),
  CONSTRAINT "catalog_organization_appearance_updated_by_type_check"
    CHECK ("updated_by_type" in ('user', 'agent', 'integration', 'system'))
);
--> statement-breakpoint
-- ---- catalog_blueprint_layout: isolation, grants and purge
ALTER TABLE catalog_blueprint_layout ENABLE ROW LEVEL SECURITY;
--> statement-breakpoint
ALTER TABLE catalog_blueprint_layout FORCE ROW LEVEL SECURITY;
--> statement-breakpoint
CREATE POLICY tenant_isolation ON catalog_blueprint_layout AS PERMISSIVE FOR ALL TO tayzu_app
  USING (tenant_id = current_setting('app.tenant_id', true))
  WITH CHECK (tenant_id = current_setting('app.tenant_id', true));
--> statement-breakpoint
GRANT SELECT, INSERT, UPDATE, DELETE ON catalog_blueprint_layout TO tayzu_app;
--> statement-breakpoint
GRANT SELECT, DELETE ON catalog_blueprint_layout TO tayzu_purge;
--> statement-breakpoint
CREATE POLICY purge_due_select ON catalog_blueprint_layout AS PERMISSIVE FOR SELECT TO tayzu_purge
  USING (EXISTS (
    SELECT 1 FROM tenant_deletion_marker m
     WHERE m.tenant_id = catalog_blueprint_layout.tenant_id
       AND m.state = 'pending' AND m.purge_after <= now()
  ));
--> statement-breakpoint
CREATE POLICY purge_due_delete ON catalog_blueprint_layout AS PERMISSIVE FOR DELETE TO tayzu_purge
  USING (EXISTS (
    SELECT 1 FROM tenant_deletion_marker m
     WHERE m.tenant_id = catalog_blueprint_layout.tenant_id
       AND m.state = 'pending' AND m.purge_after <= now()
  ));
--> statement-breakpoint
-- ---- catalog_saved_view: isolation, grants and purge
ALTER TABLE catalog_saved_view ENABLE ROW LEVEL SECURITY;
--> statement-breakpoint
ALTER TABLE catalog_saved_view FORCE ROW LEVEL SECURITY;
--> statement-breakpoint
CREATE POLICY tenant_isolation ON catalog_saved_view AS PERMISSIVE FOR ALL TO tayzu_app
  USING (tenant_id = current_setting('app.tenant_id', true))
  WITH CHECK (tenant_id = current_setting('app.tenant_id', true));
--> statement-breakpoint
GRANT SELECT, INSERT, UPDATE, DELETE ON catalog_saved_view TO tayzu_app;
--> statement-breakpoint
GRANT SELECT, DELETE ON catalog_saved_view TO tayzu_purge;
--> statement-breakpoint
CREATE POLICY purge_due_select ON catalog_saved_view AS PERMISSIVE FOR SELECT TO tayzu_purge
  USING (EXISTS (
    SELECT 1 FROM tenant_deletion_marker m
     WHERE m.tenant_id = catalog_saved_view.tenant_id
       AND m.state = 'pending' AND m.purge_after <= now()
  ));
--> statement-breakpoint
CREATE POLICY purge_due_delete ON catalog_saved_view AS PERMISSIVE FOR DELETE TO tayzu_purge
  USING (EXISTS (
    SELECT 1 FROM tenant_deletion_marker m
     WHERE m.tenant_id = catalog_saved_view.tenant_id
       AND m.state = 'pending' AND m.purge_after <= now()
  ));
--> statement-breakpoint
-- ---- catalog_organization_appearance: isolation, grants and purge
ALTER TABLE catalog_organization_appearance ENABLE ROW LEVEL SECURITY;
--> statement-breakpoint
ALTER TABLE catalog_organization_appearance FORCE ROW LEVEL SECURITY;
--> statement-breakpoint
CREATE POLICY tenant_isolation ON catalog_organization_appearance AS PERMISSIVE FOR ALL TO tayzu_app
  USING (tenant_id = current_setting('app.tenant_id', true))
  WITH CHECK (tenant_id = current_setting('app.tenant_id', true));
--> statement-breakpoint
-- No operation deletes an appearance, so `tayzu_app` gets no DELETE.
GRANT SELECT, INSERT, UPDATE ON catalog_organization_appearance TO tayzu_app;
--> statement-breakpoint
GRANT SELECT, DELETE ON catalog_organization_appearance TO tayzu_purge;
--> statement-breakpoint
CREATE POLICY purge_due_select ON catalog_organization_appearance AS PERMISSIVE FOR SELECT TO tayzu_purge
  USING (EXISTS (
    SELECT 1 FROM tenant_deletion_marker m
     WHERE m.tenant_id = catalog_organization_appearance.tenant_id
       AND m.state = 'pending' AND m.purge_after <= now()
  ));
--> statement-breakpoint
CREATE POLICY purge_due_delete ON catalog_organization_appearance AS PERMISSIVE FOR DELETE TO tayzu_purge
  USING (EXISTS (
    SELECT 1 FROM tenant_deletion_marker m
     WHERE m.tenant_id = catalog_organization_appearance.tenant_id
       AND m.state = 'pending' AND m.purge_after <= now()
  ));
