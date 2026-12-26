-- Workflows: definitions, runs, the cursor of the events, secrets, and the role of their worker (006 design D13).
CREATE TABLE "workflow" (
	"id" uuid PRIMARY KEY NOT NULL,
	"tenant_id" text NOT NULL,
	"identifier" text NOT NULL,
	"title" text NOT NULL,
	"version" integer NOT NULL,
	"last_problem" jsonb,
	"skipped_events" integer DEFAULT 0 NOT NULL,
	"created_at" timestamp with time zone NOT NULL,
	"created_by_type" text NOT NULL,
	"created_by_id" text NOT NULL,
	"updated_at" timestamp with time zone NOT NULL,
	"updated_by_type" text NOT NULL,
	"updated_by_id" text NOT NULL,
	CONSTRAINT "workflow_identifier_uq" UNIQUE("tenant_id","identifier"),
	CONSTRAINT "workflow_tenant_id_uq" UNIQUE("tenant_id","id"),
	CONSTRAINT "workflow_identifier_check" CHECK (char_length("workflow"."identifier") BETWEEN 1 AND 64),
	CONSTRAINT "workflow_title_check" CHECK (char_length("workflow"."title") BETWEEN 1 AND 120),
	CONSTRAINT "workflow_version_check" CHECK ("workflow"."version" >= 1),
	CONSTRAINT "workflow_created_by_type_check" CHECK ("workflow"."created_by_type" in ('user', 'agent', 'integration', 'system')),
	CONSTRAINT "workflow_updated_by_type_check" CHECK ("workflow"."updated_by_type" in ('user', 'agent', 'integration', 'system'))
);
--> statement-breakpoint
ALTER TABLE "workflow" ENABLE ROW LEVEL SECURITY;--> statement-breakpoint
CREATE TABLE "workflow_event_cursor" (
	"tenant_id" text PRIMARY KEY NOT NULL,
	"last_seq" bigint NOT NULL,
	"updated_at" timestamp with time zone NOT NULL
);
--> statement-breakpoint
ALTER TABLE "workflow_event_cursor" ENABLE ROW LEVEL SECURITY;--> statement-breakpoint
CREATE TABLE "workflow_node_run" (
	"id" uuid PRIMARY KEY NOT NULL,
	"tenant_id" text NOT NULL,
	"run_id" uuid NOT NULL,
	"node" text NOT NULL,
	"attempt" integer DEFAULT 1 NOT NULL,
	"state" text NOT NULL,
	"output" jsonb,
	"outlet" text,
	"request" jsonb,
	"report" jsonb,
	"reported_at" timestamp with time zone,
	"reason" text,
	"deadline" timestamp with time zone,
	"started_at" timestamp with time zone NOT NULL,
	"finished_at" timestamp with time zone,
	CONSTRAINT "workflow_node_run_attempt_uq" UNIQUE("tenant_id","run_id","node","attempt"),
	CONSTRAINT "workflow_node_run_attempt_check" CHECK ("workflow_node_run"."attempt" >= 1),
	CONSTRAINT "workflow_node_run_state_check" CHECK ("workflow_node_run"."state" in ('started', 'waiting', 'succeeded', 'failed'))
);
--> statement-breakpoint
ALTER TABLE "workflow_node_run" ENABLE ROW LEVEL SECURITY;--> statement-breakpoint
CREATE TABLE "workflow_run" (
	"id" uuid PRIMARY KEY NOT NULL,
	"tenant_id" text NOT NULL,
	"workflow_id" uuid NOT NULL,
	"version" integer NOT NULL,
	"trigger" text NOT NULL,
	"trigger_type" text NOT NULL,
	"state" text NOT NULL,
	"reason" text,
	"failed_node" text,
	"trigger_output" jsonb NOT NULL,
	"launched_by_type" text,
	"launched_by_id" text,
	"chain" integer DEFAULT 0 NOT NULL,
	"trace_parent" text,
	"event_seq" bigint,
	"scheduled_for" timestamp with time zone,
	"attempts" integer DEFAULT 0 NOT NULL,
	"lease_id" uuid,
	"lease_until" timestamp with time zone,
	"not_before" timestamp with time zone DEFAULT now() NOT NULL,
	"wait_until" timestamp with time zone,
	"created_at" timestamp with time zone NOT NULL,
	"started_at" timestamp with time zone,
	"finished_at" timestamp with time zone,
	CONSTRAINT "workflow_run_tenant_id_uq" UNIQUE("tenant_id","id"),
	CONSTRAINT "workflow_run_trigger_type_check" CHECK ("workflow_run"."trigger_type" in ('manual', 'event', 'schedule')),
	CONSTRAINT "workflow_run_state_check" CHECK ("workflow_run"."state" in ('queued', 'running', 'waiting', 'succeeded', 'failed')),
	CONSTRAINT "workflow_run_launched_by_check" CHECK (("workflow_run"."launched_by_type" is null) = ("workflow_run"."launched_by_id" is null) and ("workflow_run"."launched_by_type" is null or "workflow_run"."launched_by_type" in ('user', 'agent', 'integration', 'system'))),
	CONSTRAINT "workflow_run_chain_check" CHECK ("workflow_run"."chain" >= 0)
);
--> statement-breakpoint
ALTER TABLE "workflow_run" ENABLE ROW LEVEL SECURITY;--> statement-breakpoint
CREATE TABLE "workflow_secret" (
	"tenant_id" text NOT NULL,
	"kind" text NOT NULL,
	"name" text NOT NULL,
	"key_id" text NOT NULL,
	"wrapped_key" "bytea" NOT NULL,
	"nonce" "bytea" NOT NULL,
	"ciphertext" "bytea" NOT NULL,
	"created_at" timestamp with time zone NOT NULL,
	"created_by_type" text NOT NULL,
	"created_by_id" text NOT NULL,
	"updated_at" timestamp with time zone NOT NULL,
	"updated_by_type" text NOT NULL,
	"updated_by_id" text NOT NULL,
	CONSTRAINT "workflow_secret_pk" PRIMARY KEY("tenant_id","kind","name"),
	CONSTRAINT "workflow_secret_kind_check" CHECK ("workflow_secret"."kind" in ('secret', 'signing_key')),
	CONSTRAINT "workflow_secret_name_check" CHECK (char_length("workflow_secret"."name") BETWEEN 1 AND 64),
	CONSTRAINT "workflow_secret_created_by_type_check" CHECK ("workflow_secret"."created_by_type" in ('user', 'agent', 'integration', 'system')),
	CONSTRAINT "workflow_secret_updated_by_type_check" CHECK ("workflow_secret"."updated_by_type" in ('user', 'agent', 'integration', 'system'))
);
--> statement-breakpoint
ALTER TABLE "workflow_secret" ENABLE ROW LEVEL SECURITY;--> statement-breakpoint
CREATE TABLE "workflow_trigger" (
	"tenant_id" text NOT NULL,
	"workflow_id" uuid NOT NULL,
	"identifier" text NOT NULL,
	"type" text NOT NULL,
	"published" boolean NOT NULL,
	"blueprint_identifier" text,
	"after_seq" bigint,
	"next_at" timestamp with time zone,
	CONSTRAINT "workflow_trigger_pk" PRIMARY KEY("tenant_id","workflow_id","identifier"),
	CONSTRAINT "workflow_trigger_type_check" CHECK ("workflow_trigger"."type" in ('manual', 'event', 'schedule')),
	CONSTRAINT "workflow_trigger_shape_check" CHECK (("workflow_trigger"."type" = 'event') = ("workflow_trigger"."blueprint_identifier" is not null) and ("workflow_trigger"."type" = 'event') = ("workflow_trigger"."after_seq" is not null) and ("workflow_trigger"."type" = 'schedule') = ("workflow_trigger"."next_at" is not null))
);
--> statement-breakpoint
ALTER TABLE "workflow_trigger" ENABLE ROW LEVEL SECURITY;--> statement-breakpoint
CREATE TABLE "workflow_version" (
	"tenant_id" text NOT NULL,
	"workflow_id" uuid NOT NULL,
	"version" integer NOT NULL,
	"definition" jsonb NOT NULL,
	"created_at" timestamp with time zone NOT NULL,
	"created_by_type" text NOT NULL,
	"created_by_id" text NOT NULL,
	CONSTRAINT "workflow_version_pk" PRIMARY KEY("tenant_id","workflow_id","version"),
	CONSTRAINT "workflow_version_created_by_type_check" CHECK ("workflow_version"."created_by_type" in ('user', 'agent', 'integration', 'system'))
);
--> statement-breakpoint
ALTER TABLE "workflow_version" ENABLE ROW LEVEL SECURITY;--> statement-breakpoint
ALTER TABLE "catalog_change_event" DROP CONSTRAINT "catalog_change_event_actor_type_check";--> statement-breakpoint
ALTER TABLE "catalog_entity" DROP CONSTRAINT "catalog_entity_created_by_type_check";--> statement-breakpoint
ALTER TABLE "catalog_entity" DROP CONSTRAINT "catalog_entity_updated_by_type_check";--> statement-breakpoint
ALTER TABLE "workflow_node_run" ADD CONSTRAINT "workflow_node_run_run_fk" FOREIGN KEY ("tenant_id","run_id") REFERENCES "public"."workflow_run"("tenant_id","id") ON DELETE cascade ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "workflow_run" ADD CONSTRAINT "workflow_run_workflow_fk" FOREIGN KEY ("tenant_id","workflow_id") REFERENCES "public"."workflow"("tenant_id","id") ON DELETE cascade ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "workflow_run" ADD CONSTRAINT "workflow_run_version_fk" FOREIGN KEY ("tenant_id","workflow_id","version") REFERENCES "public"."workflow_version"("tenant_id","workflow_id","version") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "workflow_trigger" ADD CONSTRAINT "workflow_trigger_workflow_fk" FOREIGN KEY ("tenant_id","workflow_id") REFERENCES "public"."workflow"("tenant_id","id") ON DELETE cascade ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "workflow_version" ADD CONSTRAINT "workflow_version_workflow_fk" FOREIGN KEY ("tenant_id","workflow_id") REFERENCES "public"."workflow"("tenant_id","id") ON DELETE cascade ON UPDATE no action;--> statement-breakpoint
CREATE UNIQUE INDEX "workflow_run_event_uq" ON "workflow_run" USING btree ("tenant_id","workflow_id","trigger","event_seq") WHERE "workflow_run"."event_seq" is not null;--> statement-breakpoint
CREATE UNIQUE INDEX "workflow_run_schedule_uq" ON "workflow_run" USING btree ("tenant_id","workflow_id","trigger","scheduled_for") WHERE "workflow_run"."scheduled_for" is not null;--> statement-breakpoint
CREATE INDEX "workflow_run_queue_idx" ON "workflow_run" USING btree ("created_at") WHERE "workflow_run"."state" in ('queued', 'running');--> statement-breakpoint
CREATE INDEX "workflow_run_wait_idx" ON "workflow_run" USING btree ("wait_until") WHERE "workflow_run"."state" = 'waiting';--> statement-breakpoint
CREATE INDEX "workflow_run_queued_idx" ON "workflow_run" USING btree ("tenant_id") WHERE "workflow_run"."state" = 'queued';--> statement-breakpoint
CREATE INDEX "workflow_run_history_idx" ON "workflow_run" USING btree ("tenant_id","workflow_id","created_at","id");--> statement-breakpoint
CREATE INDEX "workflow_run_recent_idx" ON "workflow_run" USING btree ("tenant_id","created_at","id");--> statement-breakpoint
CREATE INDEX "workflow_run_launcher_idx" ON "workflow_run" USING btree ("tenant_id","launched_by_id","created_at","id");--> statement-breakpoint
CREATE INDEX "workflow_run_finished_idx" ON "workflow_run" USING btree ("finished_at") WHERE "workflow_run"."finished_at" is not null;--> statement-breakpoint
CREATE INDEX "workflow_trigger_event_idx" ON "workflow_trigger" USING btree ("tenant_id") WHERE "workflow_trigger"."type" = 'event' and "workflow_trigger"."published";--> statement-breakpoint
CREATE INDEX "workflow_trigger_schedule_idx" ON "workflow_trigger" USING btree ("next_at") WHERE "workflow_trigger"."type" = 'schedule' and "workflow_trigger"."published";--> statement-breakpoint
ALTER TABLE "catalog_change_event" ADD CONSTRAINT "catalog_change_event_actor_type_check" CHECK ("catalog_change_event"."actor_type" in ('user', 'agent', 'integration', 'system', 'workflow'));--> statement-breakpoint
ALTER TABLE "catalog_entity" ADD CONSTRAINT "catalog_entity_created_by_type_check" CHECK ("catalog_entity"."created_by_type" in ('user', 'agent', 'integration', 'system', 'workflow'));--> statement-breakpoint
ALTER TABLE "catalog_entity" ADD CONSTRAINT "catalog_entity_updated_by_type_check" CHECK ("catalog_entity"."updated_by_type" in ('user', 'agent', 'integration', 'system', 'workflow'));--> statement-breakpoint
CREATE POLICY "tenant_isolation" ON "workflow" AS PERMISSIVE FOR ALL TO "tayzu_app" USING ("workflow"."tenant_id" = current_setting('app.tenant_id', true)) WITH CHECK ("workflow"."tenant_id" = current_setting('app.tenant_id', true));--> statement-breakpoint
CREATE POLICY "tenant_isolation" ON "workflow_event_cursor" AS PERMISSIVE FOR ALL TO "tayzu_app" USING ("workflow_event_cursor"."tenant_id" = current_setting('app.tenant_id', true)) WITH CHECK ("workflow_event_cursor"."tenant_id" = current_setting('app.tenant_id', true));--> statement-breakpoint
CREATE POLICY "tenant_isolation" ON "workflow_node_run" AS PERMISSIVE FOR ALL TO "tayzu_app" USING ("workflow_node_run"."tenant_id" = current_setting('app.tenant_id', true)) WITH CHECK ("workflow_node_run"."tenant_id" = current_setting('app.tenant_id', true));--> statement-breakpoint
CREATE POLICY "tenant_isolation" ON "workflow_run" AS PERMISSIVE FOR ALL TO "tayzu_app" USING ("workflow_run"."tenant_id" = current_setting('app.tenant_id', true)) WITH CHECK ("workflow_run"."tenant_id" = current_setting('app.tenant_id', true));--> statement-breakpoint
CREATE POLICY "tenant_isolation" ON "workflow_secret" AS PERMISSIVE FOR ALL TO "tayzu_app" USING ("workflow_secret"."tenant_id" = current_setting('app.tenant_id', true)) WITH CHECK ("workflow_secret"."tenant_id" = current_setting('app.tenant_id', true));--> statement-breakpoint
CREATE POLICY "tenant_isolation" ON "workflow_trigger" AS PERMISSIVE FOR ALL TO "tayzu_app" USING ("workflow_trigger"."tenant_id" = current_setting('app.tenant_id', true)) WITH CHECK ("workflow_trigger"."tenant_id" = current_setting('app.tenant_id', true));--> statement-breakpoint
CREATE POLICY "tenant_isolation" ON "workflow_version" AS PERMISSIVE FOR ALL TO "tayzu_app" USING ("workflow_version"."tenant_id" = current_setting('app.tenant_id', true)) WITH CHECK ("workflow_version"."tenant_id" = current_setting('app.tenant_id', true));--> statement-breakpoint
-- ---- workflow: isolation, grants and purge
ALTER TABLE workflow FORCE ROW LEVEL SECURITY;
--> statement-breakpoint
GRANT SELECT, INSERT, UPDATE, DELETE ON workflow TO tayzu_app;
--> statement-breakpoint
GRANT SELECT, DELETE ON workflow TO tayzu_purge;
--> statement-breakpoint
CREATE POLICY purge_due_select ON workflow AS PERMISSIVE FOR SELECT TO tayzu_purge
  USING (EXISTS (
    SELECT 1 FROM tenant_deletion_marker m
     WHERE m.tenant_id = workflow.tenant_id
       AND m.state = 'pending' AND m.purge_after <= now()
  ));
--> statement-breakpoint
CREATE POLICY purge_due_delete ON workflow AS PERMISSIVE FOR DELETE TO tayzu_purge
  USING (EXISTS (
    SELECT 1 FROM tenant_deletion_marker m
     WHERE m.tenant_id = workflow.tenant_id
       AND m.state = 'pending' AND m.purge_after <= now()
  ));
--> statement-breakpoint
-- ---- workflow_version: isolation, grants and purge
ALTER TABLE workflow_version FORCE ROW LEVEL SECURITY;
--> statement-breakpoint
-- No UPDATE: a version never changes.
GRANT SELECT, INSERT, DELETE ON workflow_version TO tayzu_app;
--> statement-breakpoint
GRANT SELECT, DELETE ON workflow_version TO tayzu_purge;
--> statement-breakpoint
CREATE POLICY purge_due_select ON workflow_version AS PERMISSIVE FOR SELECT TO tayzu_purge
  USING (EXISTS (
    SELECT 1 FROM tenant_deletion_marker m
     WHERE m.tenant_id = workflow_version.tenant_id
       AND m.state = 'pending' AND m.purge_after <= now()
  ));
--> statement-breakpoint
CREATE POLICY purge_due_delete ON workflow_version AS PERMISSIVE FOR DELETE TO tayzu_purge
  USING (EXISTS (
    SELECT 1 FROM tenant_deletion_marker m
     WHERE m.tenant_id = workflow_version.tenant_id
       AND m.state = 'pending' AND m.purge_after <= now()
  ));
--> statement-breakpoint
-- ---- workflow_trigger: isolation, grants and purge
ALTER TABLE workflow_trigger FORCE ROW LEVEL SECURITY;
--> statement-breakpoint
GRANT SELECT, INSERT, UPDATE, DELETE ON workflow_trigger TO tayzu_app;
--> statement-breakpoint
GRANT SELECT, DELETE ON workflow_trigger TO tayzu_purge;
--> statement-breakpoint
CREATE POLICY purge_due_select ON workflow_trigger AS PERMISSIVE FOR SELECT TO tayzu_purge
  USING (EXISTS (
    SELECT 1 FROM tenant_deletion_marker m
     WHERE m.tenant_id = workflow_trigger.tenant_id
       AND m.state = 'pending' AND m.purge_after <= now()
  ));
--> statement-breakpoint
CREATE POLICY purge_due_delete ON workflow_trigger AS PERMISSIVE FOR DELETE TO tayzu_purge
  USING (EXISTS (
    SELECT 1 FROM tenant_deletion_marker m
     WHERE m.tenant_id = workflow_trigger.tenant_id
       AND m.state = 'pending' AND m.purge_after <= now()
  ));
--> statement-breakpoint
-- ---- workflow_run: isolation, grants and purge
ALTER TABLE workflow_run FORCE ROW LEVEL SECURITY;
--> statement-breakpoint
GRANT SELECT, INSERT, UPDATE, DELETE ON workflow_run TO tayzu_app;
--> statement-breakpoint
GRANT SELECT, DELETE ON workflow_run TO tayzu_purge;
--> statement-breakpoint
CREATE POLICY purge_due_select ON workflow_run AS PERMISSIVE FOR SELECT TO tayzu_purge
  USING (EXISTS (
    SELECT 1 FROM tenant_deletion_marker m
     WHERE m.tenant_id = workflow_run.tenant_id
       AND m.state = 'pending' AND m.purge_after <= now()
  ));
--> statement-breakpoint
CREATE POLICY purge_due_delete ON workflow_run AS PERMISSIVE FOR DELETE TO tayzu_purge
  USING (EXISTS (
    SELECT 1 FROM tenant_deletion_marker m
     WHERE m.tenant_id = workflow_run.tenant_id
       AND m.state = 'pending' AND m.purge_after <= now()
  ));
--> statement-breakpoint
-- ---- workflow_node_run: isolation, grants and purge
ALTER TABLE workflow_node_run FORCE ROW LEVEL SECURITY;
--> statement-breakpoint
GRANT SELECT, INSERT, UPDATE, DELETE ON workflow_node_run TO tayzu_app;
--> statement-breakpoint
GRANT SELECT, DELETE ON workflow_node_run TO tayzu_purge;
--> statement-breakpoint
CREATE POLICY purge_due_select ON workflow_node_run AS PERMISSIVE FOR SELECT TO tayzu_purge
  USING (EXISTS (
    SELECT 1 FROM tenant_deletion_marker m
     WHERE m.tenant_id = workflow_node_run.tenant_id
       AND m.state = 'pending' AND m.purge_after <= now()
  ));
--> statement-breakpoint
CREATE POLICY purge_due_delete ON workflow_node_run AS PERMISSIVE FOR DELETE TO tayzu_purge
  USING (EXISTS (
    SELECT 1 FROM tenant_deletion_marker m
     WHERE m.tenant_id = workflow_node_run.tenant_id
       AND m.state = 'pending' AND m.purge_after <= now()
  ));
--> statement-breakpoint
-- ---- workflow_event_cursor: isolation, grants and purge
ALTER TABLE workflow_event_cursor FORCE ROW LEVEL SECURITY;
--> statement-breakpoint
GRANT SELECT, INSERT, UPDATE ON workflow_event_cursor TO tayzu_app;
--> statement-breakpoint
GRANT SELECT, DELETE ON workflow_event_cursor TO tayzu_purge;
--> statement-breakpoint
CREATE POLICY purge_due_select ON workflow_event_cursor AS PERMISSIVE FOR SELECT TO tayzu_purge
  USING (EXISTS (
    SELECT 1 FROM tenant_deletion_marker m
     WHERE m.tenant_id = workflow_event_cursor.tenant_id
       AND m.state = 'pending' AND m.purge_after <= now()
  ));
--> statement-breakpoint
CREATE POLICY purge_due_delete ON workflow_event_cursor AS PERMISSIVE FOR DELETE TO tayzu_purge
  USING (EXISTS (
    SELECT 1 FROM tenant_deletion_marker m
     WHERE m.tenant_id = workflow_event_cursor.tenant_id
       AND m.state = 'pending' AND m.purge_after <= now()
  ));
--> statement-breakpoint
-- ---- workflow_secret: isolation, grants and purge
ALTER TABLE workflow_secret FORCE ROW LEVEL SECURITY;
--> statement-breakpoint
GRANT SELECT, INSERT, UPDATE, DELETE ON workflow_secret TO tayzu_app;
--> statement-breakpoint
GRANT SELECT, DELETE ON workflow_secret TO tayzu_purge;
--> statement-breakpoint
CREATE POLICY purge_due_select ON workflow_secret AS PERMISSIVE FOR SELECT TO tayzu_purge
  USING (EXISTS (
    SELECT 1 FROM tenant_deletion_marker m
     WHERE m.tenant_id = workflow_secret.tenant_id
       AND m.state = 'pending' AND m.purge_after <= now()
  ));
--> statement-breakpoint
CREATE POLICY purge_due_delete ON workflow_secret AS PERMISSIVE FOR DELETE TO tayzu_purge
  USING (EXISTS (
    SELECT 1 FROM tenant_deletion_marker m
     WHERE m.tenant_id = workflow_secret.tenant_id
       AND m.state = 'pending' AND m.purge_after <= now()
  ));
--> statement-breakpoint
-- ---- tayzu_workflows: the worker takes work across all tenants, and does the rest as `tayzu_app`
-- Guarded and with no login secret, as in 0018 and 0021: roles are cluster-wide, and with
-- `createrole_self_grant` cleared the migrator can never `SET ROLE` to it.
DO $$
BEGIN
  IF NOT EXISTS (SELECT 1 FROM pg_catalog.pg_roles WHERE rolname = 'tayzu_workflows') THEN
    PERFORM pg_catalog.set_config('createrole_self_grant', '', true);
    CREATE ROLE tayzu_workflows LOGIN NOSUPERUSER NOCREATEDB NOCREATEROLE NOREPLICATION NOBYPASSRLS;
  END IF;
END
$$;
--> statement-breakpoint
GRANT USAGE ON SCHEMA public TO tayzu_workflows;
--> statement-breakpoint
-- By column: which tenants have a trigger that is due, and nothing of what it does.
GRANT SELECT (tenant_id, type, published, next_at) ON workflow_trigger TO tayzu_workflows;
--> statement-breakpoint
CREATE POLICY workflows_select ON workflow_trigger AS PERMISSIVE FOR SELECT TO tayzu_workflows
  USING (true);
--> statement-breakpoint
-- Never what started a run or who.
GRANT SELECT (id, tenant_id, workflow_id, trigger_type, state, attempts, lease_id, lease_until,
  not_before, wait_until, created_at, finished_at) ON workflow_run TO tayzu_workflows;
--> statement-breakpoint
CREATE POLICY workflows_select ON workflow_run AS PERMISSIVE FOR SELECT TO tayzu_workflows
  USING (true);
--> statement-breakpoint
GRANT UPDATE (state, attempts, lease_id, lease_until, not_before, wait_until, started_at, finished_at, reason)
  ON workflow_run TO tayzu_workflows;
--> statement-breakpoint
CREATE POLICY workflows_update ON workflow_run AS PERMISSIVE FOR UPDATE TO tayzu_workflows
  USING (true) WITH CHECK (true);
--> statement-breakpoint
GRANT DELETE ON workflow_run TO tayzu_workflows;
--> statement-breakpoint
-- The retention of D13: an active or recent run cannot be deleted by mistake. Its nodes go with it.
CREATE POLICY workflows_delete ON workflow_run AS PERMISSIVE FOR DELETE TO tayzu_workflows
  USING (state IN ('succeeded', 'failed') AND finished_at < now() - interval '90 days');
--> statement-breakpoint
-- Which tenants have changes that their triggers did not see: two numbers, no event.
GRANT SELECT (tenant_id, last_seq) ON workflow_event_cursor TO tayzu_workflows;
--> statement-breakpoint
CREATE POLICY workflows_select ON workflow_event_cursor AS PERMISSIVE FOR SELECT TO tayzu_workflows
  USING (true);
--> statement-breakpoint
GRANT SELECT (tenant_id, last_seq) ON catalog_tenant_sequence TO tayzu_workflows;
--> statement-breakpoint
CREATE POLICY workflows_select ON catalog_tenant_sequence AS PERMISSIVE FOR SELECT TO tayzu_workflows
  USING (true);
--> statement-breakpoint
-- Which tenants have secrets of an old key.
GRANT SELECT (tenant_id, key_id) ON workflow_secret TO tayzu_workflows;
--> statement-breakpoint
CREATE POLICY workflows_select ON workflow_secret AS PERMISSIVE FOR SELECT TO tayzu_workflows
  USING (true);
--> statement-breakpoint
-- No work for an organization that is being deleted.
GRANT SELECT (tenant_id, state) ON tenant_deletion_marker TO tayzu_workflows;
--> statement-breakpoint
CREATE POLICY workflows_select ON tenant_deletion_marker AS PERMISSIVE FOR SELECT TO tayzu_workflows
  USING (state = 'pending');
