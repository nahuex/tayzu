-- Down script for 0019 (047 design D1). The authored order is lost; blueprints
-- go back to the `jsonb` key order.
ALTER TABLE "catalog_blueprint" DROP COLUMN IF EXISTS "display_order";
