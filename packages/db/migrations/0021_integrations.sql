-- 004 design D10: a connection of a tenant to one installation of a source.
CREATE TABLE "integration" (
  "id" uuid PRIMARY KEY NOT NULL,
  "tenant_id" text NOT NULL,
  "kind" text NOT NULL,
  "title" text NOT NULL,
  "external_id" text NOT NULL,
  "account_name" text NOT NULL,
  "mapping" jsonb NOT NULL,
  "state" text NOT NULL,
  "version" integer NOT NULL,
  "created_at" timestamp with time zone NOT NULL,
  "created_by_type" text NOT NULL,
  "created_by_id" text NOT NULL,
  "updated_at" timestamp with time zone NOT NULL,
  "updated_by_type" text NOT NULL,
  "updated_by_id" text NOT NULL,
  -- Across all tenants: an event is routed, and purged, by its installation alone.
  CONSTRAINT "integration_external_id_uq" UNIQUE ("external_id"),
  -- Target of the composite foreign keys below.
  CONSTRAINT "integration_tenant_id_uq" UNIQUE ("tenant_id", "id"),
  CONSTRAINT "integration_kind_check" CHECK ("kind" in ('github')),
  CONSTRAINT "integration_title_check" CHECK (char_length("title") BETWEEN 1 AND 80),
  CONSTRAINT "integration_state_check" CHECK ("state" in ('active', 'suspended', 'needs_attention')),
  CONSTRAINT "integration_created_by_type_check" CHECK ("created_by_type" in ('user', 'agent', 'integration', 'system')),
  CONSTRAINT "integration_updated_by_type_check" CHECK ("updated_by_type" in ('user', 'agent', 'integration', 'system'))
);
--> statement-breakpoint
-- 004 design D7: the queue of the full syncs, and their history.
CREATE TABLE "integration_run" (
  "id" uuid PRIMARY KEY NOT NULL,
  "tenant_id" text NOT NULL,
  "integration_id" uuid NOT NULL,
  "type" text NOT NULL,
  "state" text NOT NULL,
  "accept_deletions" boolean DEFAULT false NOT NULL,
  "attempts" integer DEFAULT 0 NOT NULL,
  "lease_id" uuid,
  "lease_until" timestamp with time zone,
  "not_before" timestamp with time zone DEFAULT now() NOT NULL,
  "requested_by_type" text NOT NULL,
  "requested_by_id" text NOT NULL,
  "created_at" timestamp with time zone NOT NULL,
  "started_at" timestamp with time zone,
  "finished_at" timestamp with time zone,
  "counts" jsonb DEFAULT '{}'::jsonb NOT NULL,
  "problems" jsonb DEFAULT '[]'::jsonb NOT NULL,
  "reason" text,
  CONSTRAINT "integration_run_integration_fk" FOREIGN KEY ("tenant_id", "integration_id")
    REFERENCES "integration" ("tenant_id", "id") ON DELETE CASCADE,
  CONSTRAINT "integration_run_type_check" CHECK ("type" in ('full')),
  CONSTRAINT "integration_run_state_check"
    CHECK ("state" in ('queued', 'running', 'succeeded', 'with_problems', 'failed', 'aborted')),
  CONSTRAINT "integration_run_requested_by_type_check" CHECK ("requested_by_type" in ('user', 'agent', 'integration', 'system'))
);
--> statement-breakpoint
-- One full sync at a time for an integration.
CREATE UNIQUE INDEX "integration_run_one_active_uq" ON "integration_run" ("tenant_id", "integration_id")
  WHERE "state" in ('queued', 'running');
--> statement-breakpoint
-- Taking the oldest run, a running one with a lost lease included.
CREATE INDEX "integration_run_queue_idx" ON "integration_run" ("created_at")
  WHERE "state" in ('queued', 'running');
--> statement-breakpoint
-- The history of an integration, and the cascade from it.
CREATE INDEX "integration_run_history_idx" ON "integration_run" ("tenant_id", "integration_id", "created_at");
--> statement-breakpoint
-- 004 design D5: a full sync deletes only what its integration created.
CREATE TABLE "integration_entity" (
  "tenant_id" text NOT NULL,
  "integration_id" uuid NOT NULL,
  "entity_id" uuid NOT NULL,
  "created" boolean NOT NULL,
  "last_seen_at" timestamp with time zone NOT NULL,
  CONSTRAINT "integration_entity_pk" PRIMARY KEY ("tenant_id", "integration_id", "entity_id"),
  CONSTRAINT "integration_entity_integration_fk" FOREIGN KEY ("tenant_id", "integration_id")
    REFERENCES "integration" ("tenant_id", "id") ON DELETE CASCADE,
  CONSTRAINT "integration_entity_entity_fk" FOREIGN KEY ("tenant_id", "entity_id")
    REFERENCES "catalog_entity" ("tenant_id", "id") ON DELETE CASCADE
);
--> statement-breakpoint
-- The cascade from `catalog_entity`.
CREATE INDEX "integration_entity_entity_idx" ON "integration_entity" ("tenant_id", "entity_id");
--> statement-breakpoint
-- 004 design D6: a delivery has no tenant when it arrives.
CREATE TABLE "integration_event" (
  "id" uuid PRIMARY KEY NOT NULL,
  "delivery_id" text NOT NULL,
  "kind" text NOT NULL,
  "external_id" text NOT NULL,
  "type" text NOT NULL,
  "action" text,
  "object" jsonb NOT NULL,
  "received_at" timestamp with time zone NOT NULL,
  "attempts" integer DEFAULT 0 NOT NULL,
  "not_before" timestamp with time zone DEFAULT now() NOT NULL,
  "lease_id" uuid,
  "lease_until" timestamp with time zone,
  "processed_at" timestamp with time zone,
  CONSTRAINT "integration_event_delivery_id_uq" UNIQUE ("delivery_id")
);
--> statement-breakpoint
-- The batch of an installation, oldest first, and its purge.
CREATE INDEX "integration_event_external_id_idx" ON "integration_event" ("external_id", "received_at");
--> statement-breakpoint
-- The events nobody processed: the worker looks for them every 15 seconds.
CREATE INDEX "integration_event_pending_idx" ON "integration_event" ("external_id", "received_at") WHERE "processed_at" is null;
--> statement-breakpoint
-- ---- integration: isolation, grants and purge
ALTER TABLE integration ENABLE ROW LEVEL SECURITY;
--> statement-breakpoint
ALTER TABLE integration FORCE ROW LEVEL SECURITY;
--> statement-breakpoint
CREATE POLICY tenant_isolation ON integration AS PERMISSIVE FOR ALL TO tayzu_app
  USING (tenant_id = current_setting('app.tenant_id', true))
  WITH CHECK (tenant_id = current_setting('app.tenant_id', true));
--> statement-breakpoint
GRANT SELECT, INSERT, UPDATE, DELETE ON integration TO tayzu_app;
--> statement-breakpoint
GRANT SELECT, DELETE ON integration TO tayzu_purge;
--> statement-breakpoint
CREATE POLICY purge_due_select ON integration AS PERMISSIVE FOR SELECT TO tayzu_purge
  USING (EXISTS (
    SELECT 1 FROM tenant_deletion_marker m
     WHERE m.tenant_id = integration.tenant_id
       AND m.state = 'pending' AND m.purge_after <= now()
  ));
--> statement-breakpoint
CREATE POLICY purge_due_delete ON integration AS PERMISSIVE FOR DELETE TO tayzu_purge
  USING (EXISTS (
    SELECT 1 FROM tenant_deletion_marker m
     WHERE m.tenant_id = integration.tenant_id
       AND m.state = 'pending' AND m.purge_after <= now()
  ));
--> statement-breakpoint
-- ---- integration_run: isolation, grants and purge
ALTER TABLE integration_run ENABLE ROW LEVEL SECURITY;
--> statement-breakpoint
ALTER TABLE integration_run FORCE ROW LEVEL SECURITY;
--> statement-breakpoint
CREATE POLICY tenant_isolation ON integration_run AS PERMISSIVE FOR ALL TO tayzu_app
  USING (tenant_id = current_setting('app.tenant_id', true))
  WITH CHECK (tenant_id = current_setting('app.tenant_id', true));
--> statement-breakpoint
GRANT SELECT, INSERT, UPDATE, DELETE ON integration_run TO tayzu_app;
--> statement-breakpoint
GRANT SELECT, DELETE ON integration_run TO tayzu_purge;
--> statement-breakpoint
CREATE POLICY purge_due_select ON integration_run AS PERMISSIVE FOR SELECT TO tayzu_purge
  USING (EXISTS (
    SELECT 1 FROM tenant_deletion_marker m
     WHERE m.tenant_id = integration_run.tenant_id
       AND m.state = 'pending' AND m.purge_after <= now()
  ));
--> statement-breakpoint
CREATE POLICY purge_due_delete ON integration_run AS PERMISSIVE FOR DELETE TO tayzu_purge
  USING (EXISTS (
    SELECT 1 FROM tenant_deletion_marker m
     WHERE m.tenant_id = integration_run.tenant_id
       AND m.state = 'pending' AND m.purge_after <= now()
  ));
--> statement-breakpoint
-- ---- integration_entity: isolation, grants and purge
ALTER TABLE integration_entity ENABLE ROW LEVEL SECURITY;
--> statement-breakpoint
ALTER TABLE integration_entity FORCE ROW LEVEL SECURITY;
--> statement-breakpoint
CREATE POLICY tenant_isolation ON integration_entity AS PERMISSIVE FOR ALL TO tayzu_app
  USING (tenant_id = current_setting('app.tenant_id', true))
  WITH CHECK (tenant_id = current_setting('app.tenant_id', true));
--> statement-breakpoint
GRANT SELECT, INSERT, UPDATE, DELETE ON integration_entity TO tayzu_app;
--> statement-breakpoint
GRANT SELECT, DELETE ON integration_entity TO tayzu_purge;
--> statement-breakpoint
CREATE POLICY purge_due_select ON integration_entity AS PERMISSIVE FOR SELECT TO tayzu_purge
  USING (EXISTS (
    SELECT 1 FROM tenant_deletion_marker m
     WHERE m.tenant_id = integration_entity.tenant_id
       AND m.state = 'pending' AND m.purge_after <= now()
  ));
--> statement-breakpoint
CREATE POLICY purge_due_delete ON integration_entity AS PERMISSIVE FOR DELETE TO tayzu_purge
  USING (EXISTS (
    SELECT 1 FROM tenant_deletion_marker m
     WHERE m.tenant_id = integration_entity.tenant_id
       AND m.state = 'pending' AND m.purge_after <= now()
  ));
--> statement-breakpoint
-- ---- integration_event: no tenant, so each role gets only its part
ALTER TABLE integration_event ENABLE ROW LEVEL SECURITY;
--> statement-breakpoint
ALTER TABLE integration_event FORCE ROW LEVEL SECURITY;
--> statement-breakpoint
-- The webhook stores a delivery and never reads one back.
CREATE POLICY app_insert ON integration_event AS PERMISSIVE FOR INSERT TO tayzu_app
  WITH CHECK (true);
--> statement-breakpoint
GRANT INSERT ON integration_event TO tayzu_app;
--> statement-breakpoint
GRANT SELECT (external_id), DELETE ON integration_event TO tayzu_purge;
--> statement-breakpoint
-- Through the integration, so the purge deletes the events first.
CREATE POLICY purge_due_select ON integration_event AS PERMISSIVE FOR SELECT TO tayzu_purge
  USING (EXISTS (
    SELECT 1 FROM integration i
      JOIN tenant_deletion_marker m ON m.tenant_id = i.tenant_id
     WHERE i.external_id = integration_event.external_id
       AND m.state = 'pending' AND m.purge_after <= now()
  ));
--> statement-breakpoint
CREATE POLICY purge_due_delete ON integration_event AS PERMISSIVE FOR DELETE TO tayzu_purge
  USING (EXISTS (
    SELECT 1 FROM integration i
      JOIN tenant_deletion_marker m ON m.tenant_id = i.tenant_id
     WHERE i.external_id = integration_event.external_id
       AND m.state = 'pending' AND m.purge_after <= now()
  ));
--> statement-breakpoint
-- ---- tayzu_integrations: the worker takes work across all tenants, and does the rest as `tayzu_app`
-- Guarded and with no login secret, as in 0018: roles are cluster-wide, and with
-- `createrole_self_grant` cleared the migrator can never `SET ROLE` to it.
DO $$
BEGIN
  IF NOT EXISTS (SELECT 1 FROM pg_catalog.pg_roles WHERE rolname = 'tayzu_integrations') THEN
    PERFORM pg_catalog.set_config('createrole_self_grant', '', true);
    CREATE ROLE tayzu_integrations LOGIN NOSUPERUSER NOCREATEDB NOCREATEROLE NOREPLICATION NOBYPASSRLS;
  END IF;
END
$$;
--> statement-breakpoint
GRANT USAGE ON SCHEMA public TO tayzu_integrations;
--> statement-breakpoint
-- By column: never the mapping, the title or the account name.
GRANT SELECT (id, tenant_id, kind, external_id, state) ON integration TO tayzu_integrations;
--> statement-breakpoint
-- An `installation` event suspends an integration.
GRANT UPDATE (state, updated_at) ON integration TO tayzu_integrations;
--> statement-breakpoint
CREATE POLICY integrations_select ON integration AS PERMISSIVE FOR SELECT TO tayzu_integrations
  USING (true);
--> statement-breakpoint
CREATE POLICY integrations_update ON integration AS PERMISSIVE FOR UPDATE TO tayzu_integrations
  USING (true) WITH CHECK (true);
--> statement-breakpoint
-- Never the counts or the problems of a run, which can hold a tenant's text.
GRANT SELECT (id, tenant_id, integration_id, type, state, attempts, lease_id, lease_until, not_before,
  created_at, finished_at) ON integration_run TO tayzu_integrations;
--> statement-breakpoint
GRANT INSERT, DELETE ON integration_run TO tayzu_integrations;
--> statement-breakpoint
GRANT UPDATE (state, attempts, lease_id, lease_until, not_before, started_at, finished_at, reason)
  ON integration_run TO tayzu_integrations;
--> statement-breakpoint
CREATE POLICY integrations_select ON integration_run AS PERMISSIVE FOR SELECT TO tayzu_integrations
  USING (true);
--> statement-breakpoint
CREATE POLICY integrations_insert ON integration_run AS PERMISSIVE FOR INSERT TO tayzu_integrations
  WITH CHECK (true);
--> statement-breakpoint
CREATE POLICY integrations_update ON integration_run AS PERMISSIVE FOR UPDATE TO tayzu_integrations
  USING (true) WITH CHECK (true);
--> statement-breakpoint
-- The retention of D10: an active or recent run cannot be deleted by mistake.
CREATE POLICY integrations_delete ON integration_run AS PERMISSIVE FOR DELETE TO tayzu_integrations
  USING (state NOT IN ('queued', 'running') AND finished_at < now() - interval '30 days');
--> statement-breakpoint
GRANT SELECT, UPDATE, DELETE ON integration_event TO tayzu_integrations;
--> statement-breakpoint
CREATE POLICY integrations_select ON integration_event AS PERMISSIVE FOR SELECT TO tayzu_integrations
  USING (true);
--> statement-breakpoint
CREATE POLICY integrations_update ON integration_event AS PERMISSIVE FOR UPDATE TO tayzu_integrations
  USING (true) WITH CHECK (true);
--> statement-breakpoint
CREATE POLICY integrations_delete ON integration_event AS PERMISSIVE FOR DELETE TO tayzu_integrations
  USING (true);
--> statement-breakpoint
-- 004 design D7: no work for an organization that is being deleted.
GRANT SELECT (tenant_id, state) ON tenant_deletion_marker TO tayzu_integrations;
--> statement-breakpoint
CREATE POLICY integrations_select ON tenant_deletion_marker AS PERMISSIVE FOR SELECT TO tayzu_integrations
  USING (state = 'pending');
