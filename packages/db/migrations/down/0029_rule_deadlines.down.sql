-- Down script for 0029 (057 design D8). It deletes the dates of the rules, that are worked out again, and the
-- exceptions with their history, that are not. The deadlines stay in the scorecards.
DROP TABLE IF EXISTS "catalog_rule_exception";
DROP TABLE IF EXISTS "catalog_rule_deadline_walk";
DROP TABLE IF EXISTS "catalog_rule_deadline_cursor";
DROP TABLE IF EXISTS "catalog_rule_deadline";
