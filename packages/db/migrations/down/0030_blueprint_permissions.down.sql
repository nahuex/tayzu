-- Down script for 0030 (014 design D8). It deletes the permissions of every blueprint, and the general rule is for all
-- of them again: who was left out by a list can write.
DROP TABLE IF EXISTS "catalog_blueprint_permissions";
