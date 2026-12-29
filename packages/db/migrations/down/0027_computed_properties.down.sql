-- Down script for 0027 (011 design D8). It deletes the definitions of the mirrors, the calculations and the
-- aggregations, and what the calculations gave. Nothing that somebody wrote in an entity goes with them.
DROP TABLE IF EXISTS "catalog_calculation_cursor";
DROP TABLE IF EXISTS "catalog_entity_calculation";
ALTER TABLE "catalog_blueprint" DROP COLUMN IF EXISTS "computed";
