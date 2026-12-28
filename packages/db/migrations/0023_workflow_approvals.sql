-- Workflows: the answers of people, what waits for the end of a run, and two types of trigger (055 design D6).
CREATE TABLE "workflow_response" (
	"tenant_id" text NOT NULL,
	"node_run_id" uuid NOT NULL,
	"responder_type" text NOT NULL,
	"responder_id" text NOT NULL,
	"button" text NOT NULL,
	"inputs" jsonb NOT NULL,
	"responded_at" timestamp with time zone NOT NULL,
	CONSTRAINT "workflow_response_pk" PRIMARY KEY("tenant_id","node_run_id","responder_type","responder_id"),
	CONSTRAINT "workflow_response_responder_type_check" CHECK ("workflow_response"."responder_type" in ('user', 'agent', 'integration', 'system'))
);
--> statement-breakpoint
ALTER TABLE "workflow_response" ENABLE ROW LEVEL SECURITY;--> statement-breakpoint
ALTER TABLE "workflow_run" DROP CONSTRAINT "workflow_run_trigger_type_check";--> statement-breakpoint
ALTER TABLE "workflow_trigger" DROP CONSTRAINT "workflow_trigger_type_check";--> statement-breakpoint
ALTER TABLE "workflow_trigger" DROP CONSTRAINT "workflow_trigger_shape_check";--> statement-breakpoint
ALTER TABLE "workflow_node_run" ADD COLUMN "asks" jsonb;--> statement-breakpoint
ALTER TABLE "workflow_run" ADD COLUMN "caused_by" jsonb;--> statement-breakpoint
ALTER TABLE "workflow_run" ADD COLUMN "output" jsonb;--> statement-breakpoint
-- Nothing waits for the runs of before. No UPDATE: the owner of a table with FORCE sees no row.
ALTER TABLE "workflow_run" ADD COLUMN "concluded" boolean DEFAULT true NOT NULL;--> statement-breakpoint
ALTER TABLE "workflow_run" ALTER COLUMN "concluded" SET DEFAULT false;--> statement-breakpoint
ALTER TABLE "workflow_trigger" ADD COLUMN "source_workflow" text;--> statement-breakpoint
-- Before the foreign key that needs it.
ALTER TABLE "workflow_node_run" ADD CONSTRAINT "workflow_node_run_tenant_id_uq" UNIQUE("tenant_id","id");--> statement-breakpoint
ALTER TABLE "workflow_response" ADD CONSTRAINT "workflow_response_node_run_fk" FOREIGN KEY ("tenant_id","node_run_id") REFERENCES "public"."workflow_node_run"("tenant_id","id") ON DELETE cascade ON UPDATE no action;--> statement-breakpoint
CREATE INDEX "workflow_node_run_asks_idx" ON "workflow_node_run" USING btree ("tenant_id","started_at") WHERE "workflow_node_run"."state" = 'waiting' and "workflow_node_run"."asks" is not null;--> statement-breakpoint
CREATE INDEX "workflow_run_conclude_idx" ON "workflow_run" USING btree ("tenant_id","finished_at") WHERE "workflow_run"."finished_at" is not null and not "workflow_run"."concluded";--> statement-breakpoint
CREATE INDEX "workflow_run_waiting_idx" ON "workflow_run" USING btree ("tenant_id") WHERE "workflow_run"."state" = 'waiting';--> statement-breakpoint
CREATE INDEX "workflow_trigger_run_idx" ON "workflow_trigger" USING btree ("tenant_id","source_workflow") WHERE "workflow_trigger"."type" = 'run' and "workflow_trigger"."published";--> statement-breakpoint
ALTER TABLE "workflow_run" ADD CONSTRAINT "workflow_run_trigger_type_check" CHECK ("workflow_run"."trigger_type" in ('manual', 'event', 'schedule', 'workflow', 'run'));--> statement-breakpoint
ALTER TABLE "workflow_trigger" ADD CONSTRAINT "workflow_trigger_type_check" CHECK ("workflow_trigger"."type" in ('manual', 'event', 'schedule', 'workflow', 'run'));--> statement-breakpoint
ALTER TABLE "workflow_trigger" ADD CONSTRAINT "workflow_trigger_shape_check" CHECK (("workflow_trigger"."type" = 'event') = ("workflow_trigger"."blueprint_identifier" is not null) and ("workflow_trigger"."type" = 'event') = ("workflow_trigger"."after_seq" is not null) and ("workflow_trigger"."type" = 'schedule') = ("workflow_trigger"."next_at" is not null) and ("workflow_trigger"."type" = 'run') = ("workflow_trigger"."source_workflow" is not null));--> statement-breakpoint
CREATE POLICY "tenant_isolation" ON "workflow_response" AS PERMISSIVE FOR ALL TO "tayzu_app" USING ("workflow_response"."tenant_id" = current_setting('app.tenant_id', true)) WITH CHECK ("workflow_response"."tenant_id" = current_setting('app.tenant_id', true));--> statement-breakpoint
-- ---- workflow_response: isolation, grants and purge
ALTER TABLE workflow_response FORCE ROW LEVEL SECURITY;
--> statement-breakpoint
-- No UPDATE and no DELETE: an answer never changes. It goes with its run, by cascade.
GRANT SELECT, INSERT ON workflow_response TO tayzu_app;
--> statement-breakpoint
GRANT SELECT, DELETE ON workflow_response TO tayzu_purge;
--> statement-breakpoint
CREATE POLICY purge_due_select ON workflow_response AS PERMISSIVE FOR SELECT TO tayzu_purge
  USING (EXISTS (
    SELECT 1 FROM tenant_deletion_marker m
     WHERE m.tenant_id = workflow_response.tenant_id
       AND m.state = 'pending' AND m.purge_after <= now()
  ));
--> statement-breakpoint
CREATE POLICY purge_due_delete ON workflow_response AS PERMISSIVE FOR DELETE TO tayzu_purge
  USING (EXISTS (
    SELECT 1 FROM tenant_deletion_marker m
     WHERE m.tenant_id = workflow_response.tenant_id
       AND m.state = 'pending' AND m.purge_after <= now()
  ));
--> statement-breakpoint
-- ---- tayzu_workflows: which organizations have a run that ended and was not concluded
GRANT SELECT (concluded) ON workflow_run TO tayzu_workflows;
