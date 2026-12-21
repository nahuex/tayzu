# A module holding a target and its setting, as infra/modules/vault declares
# the key vault and its diagnostic setting, for the TAYZU_MON_003 self-test.
# Never applied, never part of infra/.

variable "location" {
  type = string
}

variable "workspace_id" {
  type = string
}

resource "azurerm_key_vault" "this" {
  name                = "tayzu-fixture-module-kv"
  location            = var.location
  resource_group_name = "rg"
  tenant_id           = "00000000-0000-0000-0000-000000000000"
  sku_name            = "standard"
}

# AuditEvent, Dedicated, the workspace id from the caller: passes.
resource "azurerm_monitor_diagnostic_setting" "vault" {
  name                           = "tayzu-logs"
  target_resource_id             = azurerm_key_vault.this.id
  log_analytics_workspace_id     = var.workspace_id
  log_analytics_destination_type = "Dedicated"

  enabled_log {
    category = "AuditEvent"
  }
}
