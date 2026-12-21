# The shape of infra/modules/subscription for the TAYZU_SUB_002 self-test
# (046 task 8.3): the setting beside its data block, counted on the
# variable, the workspace id from the caller.

variable "log_analytics_workspace_id" {
  type = string
}

variable "activity_log_export_enabled" {
  type = bool
}

data "azurerm_subscription" "current" {}

resource "azurerm_monitor_diagnostic_setting" "activity_log" {
  count = var.activity_log_export_enabled ? 1 : 0

  name                       = "tayzu-fixture-activity-log"
  target_resource_id         = data.azurerm_subscription.current.id
  log_analytics_workspace_id = var.log_analytics_workspace_id

  enabled_log {
    category = "Administrative"
  }
  enabled_log {
    category = "Security"
  }
  enabled_log {
    category = "Policy"
  }
  enabled_log {
    category = "Alert"
  }
}
