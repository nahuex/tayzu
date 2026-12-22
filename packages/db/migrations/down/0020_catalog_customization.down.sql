-- Down script for 0020 (047 design D4 to D6). It deletes every layout, view and
-- appearance; the catalog itself is untouched. Policies and grants go with the
-- tables.
DROP TABLE IF EXISTS "catalog_organization_appearance";
DROP TABLE IF EXISTS "catalog_saved_view";
DROP TABLE IF EXISTS "catalog_blueprint_layout";
