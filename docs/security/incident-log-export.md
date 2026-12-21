# Incident log export

How an operator exports the security events of one tenant or of one actor from
the environment's Log Analytics workspace and hands them to the GSOC in an
incident (`046` design D10 and D14, gate G6, Resolved decisions Q14 and Q45).
The retention of every table queried here is 365 days interactive and 730 days
in total, declared in `infra/retention.json`; `apps/api/src/infra-alerts.test.ts`
fails when a table named in a KQL block of this file is missing from that list.

## What is exported

The security events are the `catalog.security.*`, `catalog.audit.*` and
`auth.security.*` log events. The collector copies each record's event name into
the attribute `event.name` (Q95), and the records land in `AppTraces` with their
attributes in `Properties`. They carry the tenant id (`tayzu.tenant.id`) and
opaque actor ids (`tayzu.actor.id`, `tayzu.actor.on_behalf_of.id`), never tenant
free text, so the export holds no property value, title or description.

The Cerbos decision log is the standard output of the `cerbos` sidecar of the
API and of the backfill and reconcile jobs, in `ContainerAppConsoleLogs`. It records principal
and resource ids and a closed set of attributes (`048` design D10).

## Before you run

- Work through the operator path with a personal Entra account under PIM, as
  for every other operator step (Q47).
- Set `TenantId` or `ActorId` and the time range in the `let` statements at the
  top of the query. Ids are opaque values; never paste free text from a ticket
  into a query.
- Interactive retention is 365 days. To cover older events, up to the 730-day
  total, run the same query as a search job on the table, which writes the
  matching long-term rows into a new results table to query.

## A tenant's security events

```kusto
// The security events of one tenant, oldest first.
let TenantId = "<tenant id>";
let From = ago(30d);
let To = now();
AppTraces
| where TimeGenerated between (From .. To)
| extend EventName = tostring(Properties["event.name"])
| where EventName startswith "catalog.security."
    or EventName startswith "catalog.audit."
    or EventName startswith "auth.security."
| where tostring(Properties["tayzu.tenant.id"]) == TenantId
| project
    TimeGenerated,
    EventName,
    TenantId = tostring(Properties["tayzu.tenant.id"]),
    ActorType = tostring(Properties["tayzu.actor.type"]),
    ActorId = tostring(Properties["tayzu.actor.id"]),
    OnBehalfOfType = tostring(Properties["tayzu.actor.on_behalf_of.type"]),
    OnBehalfOfId = tostring(Properties["tayzu.actor.on_behalf_of.id"]),
    AppRoleName,
    OperationId,
    Properties
| order by TimeGenerated asc
```

## An actor's security events

An actor matches as the acting principal or as the principal an agent acted on
behalf of. Leave `TenantId` empty to search every tenant.

```kusto
// The security events of one actor, oldest first.
let ActorId = "<actor id>";
let TenantId = "";
let From = ago(30d);
let To = now();
AppTraces
| where TimeGenerated between (From .. To)
| extend EventName = tostring(Properties["event.name"])
| where EventName startswith "catalog.security."
    or EventName startswith "catalog.audit."
    or EventName startswith "auth.security."
| where tostring(Properties["tayzu.actor.id"]) == ActorId
    or tostring(Properties["tayzu.actor.on_behalf_of.id"]) == ActorId
| where isempty(TenantId) or tostring(Properties["tayzu.tenant.id"]) == TenantId
| project
    TimeGenerated,
    EventName,
    TenantId = tostring(Properties["tayzu.tenant.id"]),
    ActorType = tostring(Properties["tayzu.actor.type"]),
    ActorId = tostring(Properties["tayzu.actor.id"]),
    OnBehalfOfType = tostring(Properties["tayzu.actor.on_behalf_of.type"]),
    OnBehalfOfId = tostring(Properties["tayzu.actor.on_behalf_of.id"]),
    AppRoleName,
    OperationId,
    Properties
| order by TimeGenerated asc
```

The Cerbos decisions about the same actor, from the sidecar's decision log:

```kusto
// The Cerbos decision log lines that name one actor, oldest first.
let ActorId = "<actor id>";
let From = ago(30d);
let To = now();
ContainerAppConsoleLogs
| where TimeGenerated between (From .. To)
| where ContainerName == "cerbos"
| where Log has ActorId
| project TimeGenerated, ContainerAppName, JobName, RevisionName, Log
| order by TimeGenerated asc
```

The column names of `ContainerAppConsoleLogs` are read from Azure's table
reference; `049` runs every query of this file against the real workspace, as it
does for the alert queries.

## Export and hand-off

1. Run the query in the workspace's Logs view and export the result as CSV, or
   run it with `az monitor log-analytics query` against the workspace's
   customer id. A result that reaches the query API's row limit is split into
   smaller time ranges and exported in parts.
2. Record in the incident record who ran which query, for which ids and time
   range, and the row count of each part. Never attach the export to a GitHub
   issue, a pull request or a chat.
3. Hand the files to the GSOC through the channel the incident names, then
   delete the local copies.
4. Record the time from the GSOC's request to the hand-off in the table below.

## Time to the SOC

The estimate to hand the logs to the GSOC in an incident is 48 hours (`003`
design, Q35). Q14 keeps that estimate and records the measured value: `049`
runs this export in the sandbox rehearsal and fills the measured time
(`G-TEL-KQL-EXPORT-TIMED` in the [rehearsal runbook](../release/rehearsal-runbook.md)).

| Item                      | Value    |
| ------------------------- | -------- |
| Estimate (Q14)            | 48 hours |
| Measured time (`049`)     |          |
| Measured on (date, UTC)   |          |
| Measured by               |          |
| Query parts and row count |          |
