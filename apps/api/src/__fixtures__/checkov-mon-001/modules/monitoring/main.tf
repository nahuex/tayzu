# A `monitoring` module for the TAYZU_MON_001 self-test, as
# infra/modules/monitoring declares the environment's workspace and its
# tables. Never applied, never part of infra/.

variable "location" {
  type = string
}

resource "azurerm_log_analytics_workspace" "this" {
  name                         = "tayzu-fixture-module-log"
  location                     = var.location
  resource_group_name          = "rg"
  retention_in_days            = 365
  local_authentication_enabled = false
}

# A for_each over a list of names, with literal retention, in a module: each
# instance passes.
resource "azurerm_log_analytics_workspace_table" "security" {
  for_each                = toset(["AZKVAuditLogs", "PGSQLServerLogs"])
  name                    = each.key
  workspace_id            = azurerm_log_analytics_workspace.this.id
  retention_in_days       = 365
  total_retention_in_days = 730
}
