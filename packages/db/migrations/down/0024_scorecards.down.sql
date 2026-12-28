-- Down script for 0024 (012 design D7). It deletes every scorecard; the catalog
-- itself is untouched. Policies and grants go with the table.
DROP TABLE IF EXISTS "catalog_scorecard";
