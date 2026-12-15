# The `monitoring` module of design D1 (046): the environment's Log Analytics
# workspace, the retention of its security tables, the workspace-based
# Application Insights component and the orphan-marker check's Tayzu Orphan
# Marker Reader role with its assignment (design D2, D8, D10, D19; Q38, Q41,
# Q45, Q56, Q65, Q93, Q96, Q101). They are in one module because Checkov
# makes no connection across modules (policies TAYZU_MON_001, TAYZU_MON_002
# and TAYZU_ID_006). Every invariant-bearing argument is a literal or a plain
# variable, so that the static checks see it (design D2). The workspace's
# CanNotDelete lock is set by the bootstrap, outside the IaC (D4, Q94).

# ---- The workspace (D10, Q41; policy TAYZU_MON_002) ----

# One workspace per environment, 365 days by default, with local (shared-key)
# authentication off, so only Entra tokens query or ingest (Q41). azurerm
# 5.14.0 still exports its primary and secondary shared keys into the state;
# they do not authenticate while local authentication is off, and they are a
# residual recorded in docs/security/secrets.md (Q41). Located in the
# environment's region (D1; policy TAYZU_NET_006).
resource "azurerm_log_analytics_workspace" "this" {
  name                         = var.workspace_name
  location                     = var.location
  resource_group_name          = var.resource_group_name
  sku                          = "PerGB2018"
  retention_in_days            = 365
  local_authentication_enabled = false
}

# ---- The retention of the security tables (D10; Q38, Q45, Q56; policy
# TAYZU_MON_001) ----

# The tables that hold security, audit, decision, ingress, WAF, container,
# database and Activity Log records, named in infra/retention.json (as
# infra/workloads.json is read): the five App* tables of Application
# Insights, ContainerAppConsoleLogs and ContainerAppSystemLogs, AZKVAuditLogs,
# AzureActivity (Q45), AzureDiagnostics for Front Door (Q56) and
# PGSQLServerLogs. Every table an alert (infra/alerts/*.kql) or the log-export
# runbook queries must be in that file too (Q45).
locals {
  retention_tables = jsondecode(file("${path.module}/../../retention.json"))
}

# 365 days interactive and 730 in total (Q38: "archive to 24 months" read as
# 24 months in total), on the default Analytics plan. The retention values
# are literals, never read from the decoded file, so that Checkov grades them
# (TAYZU_MON_001).
resource "azurerm_log_analytics_workspace_table" "security" {
  for_each = local.retention_tables

  name                    = each.key
  workspace_id            = azurerm_log_analytics_workspace.this.id
  retention_in_days       = 365
  total_retention_in_days = 730
}

# ---- Application Insights (D8, Q41, Q65; policy TAYZU_MON_002) ----

# Workspace-based, on the workspace above, and declared through azapi with no
# response_export_values, so the instrumentation key and connection string
# never reach the state (Q41); the secrets check refuses
# azurerm_application_insights. Local authentication is off: the collector
# ingests with its managed identity, which holds Monitoring Metrics Publisher
# on this component (Q65; the identities module builds the same id from the
# root's local.application_insights_name). Located in the environment's
# region (D1; policy TAYZU_NET_006).
resource "azapi_resource" "application_insights" {
  type      = "Microsoft.Insights/components@2020-02-02"
  name      = var.application_insights_name
  parent_id = var.resource_group_id
  location  = var.location

  body = {
    kind = "web"
    properties = {
      Application_Type    = "web"
      WorkspaceResourceId = azurerm_log_analytics_workspace.this.id
      DisableLocalAuth    = true
    }
  }
}

# ---- The Tayzu Orphan Marker Reader role and its assignment (D19; Q93, Q96,
# Q101; policy TAYZU_ID_006) ----

# The orphan-marker check reads AppTraces and no other table: the workspace
# read, the query read and the AppTraces read, no data action. Defined and
# assignable at the one workspace only, here beside it, because Checkov makes
# no connection across modules (as for TAYZU_ACS_001).
resource "azurerm_role_definition" "orphan_marker_reader" {
  # Deterministic (046 Q93): the bootstrap's role-assignment condition names
  # this id before the first apply, and a recreation keeps it. Unique per
  # environment and role.
  role_definition_id = uuidv5("url", "https://tayzu.dev/${var.environment}/role/orphan-marker-reader")

  name              = "Tayzu Orphan Marker Reader"
  description       = "Queries the AppTraces table of the one Tayzu Log Analytics workspace, nothing else (046 design D19, Q96)."
  scope             = azurerm_log_analytics_workspace.this.id
  assignable_scopes = [azurerm_log_analytics_workspace.this.id]

  permissions {
    actions = [
      "Microsoft.OperationalInsights/workspaces/read",
      "Microsoft.OperationalInsights/workspaces/query/read",
      "Microsoft.OperationalInsights/workspaces/query/AppTraces/read",
    ]
  }
}

# Its one assignment, at the workspace, to the check job's identity, created
# once workload_secrets_ready is on, with the job (design D5, N10), in the one
# gate form Checkov renders (policy TAYZU_APP_006).
resource "azurerm_role_assignment" "orphan_marker_reader" {
  count = var.workload_secrets_ready ? 1 : 0

  scope              = azurerm_log_analytics_workspace.this.id
  role_definition_id = azurerm_role_definition.orphan_marker_reader.role_definition_resource_id
  principal_id       = var.orphan_check_principal_id
  principal_type     = "ServicePrincipal"
}
