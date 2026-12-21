# The self-test root of policy TAYZU_MON_001 (046 task 8.1, design D10; Q38):
# every Log Analytics table keeps 365 days interactive and 730 days in total,
# in a declared workspace. Read by apps/api/src/infra-monitoring.test.ts only;
# never applied, never part of infra/.

variable "region" {
  type = string
}

module "monitoring" {
  source   = "./modules/monitoring"
  location = var.region
}

resource "azurerm_log_analytics_workspace" "root" {
  name                         = "tayzu-fixture-log"
  location                     = var.region
  resource_group_name          = "rg"
  retention_in_days            = 365
  local_authentication_enabled = false
}

# 365 interactive, 730 in total, the default plan: passes.
resource "azurerm_log_analytics_workspace_table" "compliant" {
  name                    = "AzureActivity"
  workspace_id            = azurerm_log_analytics_workspace.root.id
  retention_in_days       = 365
  total_retention_in_days = 730
}

# The same with the Analytics plan declared: passes.
resource "azurerm_log_analytics_workspace_table" "analytics_plan" {
  name                    = "AzureDiagnostics"
  workspace_id            = azurerm_log_analytics_workspace.root.id
  plan                    = "Analytics"
  retention_in_days       = 365
  total_retention_in_days = 730
}

# 90 days interactive: fails.
resource "azurerm_log_analytics_workspace_table" "interactive_90_days" {
  name                    = "AppTraces"
  workspace_id            = azurerm_log_analytics_workspace.root.id
  retention_in_days       = 90
  total_retention_in_days = 730
}

# Interactive retention left to the workspace's default: fails.
resource "azurerm_log_analytics_workspace_table" "interactive_unset" {
  name                    = "AppRequests"
  workspace_id            = azurerm_log_analytics_workspace.root.id
  total_retention_in_days = 730
}

# 365 days in total, no archive (Q38's "archive to 24 months"): fails.
resource "azurerm_log_analytics_workspace_table" "total_365_days" {
  name                    = "AppExceptions"
  workspace_id            = azurerm_log_analytics_workspace.root.id
  retention_in_days       = 365
  total_retention_in_days = 365
}

# Total retention left unset: fails.
resource "azurerm_log_analytics_workspace_table" "total_unset" {
  name              = "AppDependencies"
  workspace_id      = azurerm_log_analytics_workspace.root.id
  retention_in_days = 365
}

# The Basic plan, which cannot keep 365 interactive days: fails.
resource "azurerm_log_analytics_workspace_table" "basic_plan" {
  name                    = "ContainerAppConsoleLogs"
  workspace_id            = azurerm_log_analytics_workspace.root.id
  plan                    = "Basic"
  retention_in_days       = 365
  total_retention_in_days = 730
}

# A literal workspace id, no declared workspace: fails.
resource "azurerm_log_analytics_workspace_table" "literal_workspace" {
  name                    = "ContainerAppSystemLogs"
  workspace_id            = "/subscriptions/00000000-0000-0000-0000-000000000000/resourceGroups/rg/providers/Microsoft.OperationalInsights/workspaces/other"
  retention_in_days       = 365
  total_retention_in_days = 730
}
