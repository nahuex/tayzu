-- Workflows: cancel, try again, and what a receiver says while it works (007 design D8).
CREATE TABLE "workflow_node_log" (
	"tenant_id" text NOT NULL,
	"node_run_id" uuid NOT NULL,
	"seq" integer NOT NULL,
	"received_at" timestamp with time zone NOT NULL,
	"content" jsonb NOT NULL,
	"shown" boolean DEFAULT false NOT NULL,
	CONSTRAINT "workflow_node_log_pk" PRIMARY KEY("tenant_id","node_run_id","seq"),
	CONSTRAINT "workflow_node_log_seq_check" CHECK ("workflow_node_log"."seq" >= 1)
);
--> statement-breakpoint
ALTER TABLE "workflow_node_log" ENABLE ROW LEVEL SECURITY;--> statement-breakpoint
ALTER TABLE "workflow_run" DROP CONSTRAINT "workflow_run_state_check";--> statement-breakpoint
ALTER TABLE "workflow_node_run" ADD COLUMN "links" jsonb;--> statement-breakpoint
ALTER TABLE "workflow_node_run" ADD COLUMN "webhook_id" uuid;--> statement-breakpoint
ALTER TABLE "workflow_run" ADD COLUMN "cancelled_by_type" text;--> statement-breakpoint
ALTER TABLE "workflow_run" ADD COLUMN "cancelled_by_id" text;--> statement-breakpoint
ALTER TABLE "workflow_run" ADD COLUMN "cancel_requested_at" timestamp with time zone;--> statement-breakpoint
ALTER TABLE "workflow_run" ADD COLUMN "retries" integer DEFAULT 0 NOT NULL;--> statement-breakpoint
ALTER TABLE "workflow_run" ADD COLUMN "last_retry_at" timestamp with time zone;--> statement-breakpoint
ALTER TABLE "workflow_run" ADD COLUMN "first_finished_at" timestamp with time zone;--> statement-breakpoint
ALTER TABLE "workflow_run" ADD COLUMN "cause_unknown" boolean DEFAULT false NOT NULL;--> statement-breakpoint
ALTER TABLE "workflow_node_log" ADD CONSTRAINT "workflow_node_log_node_run_fk" FOREIGN KEY ("tenant_id","node_run_id") REFERENCES "public"."workflow_node_run"("tenant_id","id") ON DELETE cascade ON UPDATE no action;--> statement-breakpoint
CREATE INDEX "workflow_node_log_hidden_idx" ON "workflow_node_log" USING btree ("tenant_id","node_run_id") WHERE not "workflow_node_log"."shown";--> statement-breakpoint
CREATE INDEX "workflow_run_state_idx" ON "workflow_run" USING btree ("tenant_id","state","created_at","id");--> statement-breakpoint
ALTER TABLE "workflow_run" ADD CONSTRAINT "workflow_run_cancelled_by_check" CHECK (("workflow_run"."cancelled_by_type" is null) = ("workflow_run"."cancel_requested_at" is null) and ("workflow_run"."cancelled_by_id" is null) = ("workflow_run"."cancel_requested_at" is null) and ("workflow_run"."cancelled_by_type" is null or "workflow_run"."cancelled_by_type" in ('user', 'agent', 'integration', 'system')));--> statement-breakpoint
ALTER TABLE "workflow_run" ADD CONSTRAINT "workflow_run_cancelled_check" CHECK ("workflow_run"."state" <> 'cancelled' or "workflow_run"."cancel_requested_at" is not null);--> statement-breakpoint
ALTER TABLE "workflow_run" ADD CONSTRAINT "workflow_run_retries_check" CHECK ("workflow_run"."retries" >= 0);--> statement-breakpoint
ALTER TABLE "workflow_run" ADD CONSTRAINT "workflow_run_state_check" CHECK ("workflow_run"."state" in ('queued', 'running', 'waiting', 'succeeded', 'failed', 'cancelled'));--> statement-breakpoint
CREATE POLICY "tenant_isolation" ON "workflow_node_log" AS PERMISSIVE FOR ALL TO "tayzu_app" USING ("workflow_node_log"."tenant_id" = current_setting('app.tenant_id', true)) WITH CHECK ("workflow_node_log"."tenant_id" = current_setting('app.tenant_id', true));--> statement-breakpoint
-- ---- workflow_node_log: isolation, grants and purge
ALTER TABLE workflow_node_log FORCE ROW LEVEL SECURITY;
--> statement-breakpoint
-- No DELETE: its lines go with their run, by cascade.
GRANT SELECT, INSERT, UPDATE ON workflow_node_log TO tayzu_app;
--> statement-breakpoint
GRANT SELECT, DELETE ON workflow_node_log TO tayzu_purge;
--> statement-breakpoint
CREATE POLICY purge_due_select ON workflow_node_log AS PERMISSIVE FOR SELECT TO tayzu_purge
  USING (EXISTS (
    SELECT 1 FROM tenant_deletion_marker m
     WHERE m.tenant_id = workflow_node_log.tenant_id
       AND m.state = 'pending' AND m.purge_after <= now()
  ));
--> statement-breakpoint
CREATE POLICY purge_due_delete ON workflow_node_log AS PERMISSIVE FOR DELETE TO tayzu_purge
  USING (EXISTS (
    SELECT 1 FROM tenant_deletion_marker m
     WHERE m.tenant_id = workflow_node_log.tenant_id
       AND m.state = 'pending' AND m.purge_after <= now()
  ));
--> statement-breakpoint
-- ---- tayzu_workflows: which organizations have lines to show, and which runs somebody cancels.
-- Never the lines, nor who asked.
GRANT SELECT (tenant_id, shown) ON workflow_node_log TO tayzu_workflows;
--> statement-breakpoint
CREATE POLICY workflows_select ON workflow_node_log AS PERMISSIVE FOR SELECT TO tayzu_workflows
  USING (true);
--> statement-breakpoint
GRANT SELECT (cancel_requested_at) ON workflow_run TO tayzu_workflows;
--> statement-breakpoint
DROP POLICY workflows_delete ON workflow_run;
--> statement-breakpoint
CREATE POLICY workflows_delete ON workflow_run AS PERMISSIVE FOR DELETE TO tayzu_workflows
  USING (state IN ('succeeded', 'failed', 'cancelled') AND finished_at < now() - interval '90 days');
