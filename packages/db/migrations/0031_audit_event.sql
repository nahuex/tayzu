-- 015 design D1: what an organization configures and is no blueprint nor entity, and who changed it.
CREATE TABLE "audit_event" (
	"tenant_id" text NOT NULL,
	"seq" bigint NOT NULL,
	"occurred_at" timestamp with time zone NOT NULL,
	"actor_type" text NOT NULL,
	"actor_id" text NOT NULL,
	"on_behalf_of_type" text,
	"on_behalf_of_id" text,
	"action" text NOT NULL,
	"resource_kind" text NOT NULL,
	"resource_id" text NOT NULL,
	"resource_name" text,
	"blueprint_identifier" text,
	"changed_fields" text[] NOT NULL,
	"before" jsonb,
	"after" jsonb,
	"trace_id" text,
	CONSTRAINT "audit_event_pk" PRIMARY KEY("tenant_id","seq"),
	CONSTRAINT "audit_event_actor_type_check" CHECK ("audit_event"."actor_type" in ('user', 'agent', 'integration', 'system', 'workflow')),
	CONSTRAINT "audit_event_on_behalf_of_type_check" CHECK ("audit_event"."on_behalf_of_type" is null or "audit_event"."on_behalf_of_type" in ('user', 'agent', 'integration', 'system')),
	CONSTRAINT "audit_event_on_behalf_of_pair_check" CHECK (("audit_event"."on_behalf_of_type" is null) = ("audit_event"."on_behalf_of_id" is null)),
	CONSTRAINT "audit_event_action_check" CHECK ("audit_event"."action" in ('created', 'updated', 'deleted'))
);
--> statement-breakpoint
ALTER TABLE "audit_event" ENABLE ROW LEVEL SECURITY;--> statement-breakpoint
CREATE INDEX "audit_event_person_idx" ON "audit_event" USING btree ("tenant_id",coalesce("on_behalf_of_id", "actor_id"),"seq");--> statement-breakpoint
CREATE INDEX "catalog_change_event_person_idx" ON "catalog_change_event" USING btree ("tenant_id",coalesce("on_behalf_of_id", "actor_id"),"seq") WHERE "catalog_change_event"."actor_type" = 'user' or "catalog_change_event"."on_behalf_of_id" is not null;--> statement-breakpoint
CREATE INDEX "catalog_change_event_blueprints_idx" ON "catalog_change_event" USING btree ("tenant_id","seq") WHERE "catalog_change_event"."resource_kind" = 'blueprint';--> statement-breakpoint
CREATE POLICY "tenant_isolation" ON "audit_event" AS PERMISSIVE FOR ALL TO "tayzu_app" USING ("audit_event"."tenant_id" = current_setting('app.tenant_id', true)) WITH CHECK ("audit_event"."tenant_id" = current_setting('app.tenant_id', true));
--> statement-breakpoint
-- ---- isolation, grants and purge. Nobody updates, and only the purge deletes.
ALTER TABLE audit_event FORCE ROW LEVEL SECURITY;
--> statement-breakpoint
GRANT SELECT, INSERT ON audit_event TO tayzu_app;
--> statement-breakpoint
GRANT SELECT, DELETE ON audit_event TO tayzu_purge;
--> statement-breakpoint
CREATE POLICY purge_due_select ON audit_event AS PERMISSIVE FOR SELECT TO tayzu_purge
  USING (EXISTS (
    SELECT 1 FROM tenant_deletion_marker m
     WHERE m.tenant_id = audit_event.tenant_id
       AND m.state = 'pending' AND m.purge_after <= now()
  ));
--> statement-breakpoint
CREATE POLICY purge_due_delete ON audit_event AS PERMISSIVE FOR DELETE TO tayzu_purge
  USING (EXISTS (
    SELECT 1 FROM tenant_deletion_marker m
     WHERE m.tenant_id = audit_event.tenant_id
       AND m.state = 'pending' AND m.purge_after <= now()
  ));
--> statement-breakpoint
-- ---- append-only, as catalog_change_event (0001 and 0013): for the owner of the table too
CREATE FUNCTION audit_event_append_only() RETURNS trigger
    LANGUAGE plpgsql
    AS $$
BEGIN
  IF TG_OP = 'DELETE' AND current_user = 'tayzu_purge' THEN
    RETURN OLD;
  END IF;
  RAISE EXCEPTION 'audit_event is append-only: % is not allowed', TG_OP;
END;
$$;
--> statement-breakpoint
CREATE TRIGGER audit_event_append_only
    BEFORE UPDATE OR DELETE ON audit_event
    FOR EACH ROW
    EXECUTE FUNCTION audit_event_append_only();
--> statement-breakpoint
CREATE TRIGGER audit_event_append_only_truncate
    BEFORE TRUNCATE ON audit_event
    FOR EACH STATEMENT
    EXECUTE FUNCTION audit_event_append_only();
