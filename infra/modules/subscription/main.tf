# The `subscription` module of design D16 (046): the subscription-level
# resources, the only ones outside the environment's resource group. Task
# 8.3 adds the Activity Log export (design D10; Q45; policy TAYZU_SUB_002).
# Every invariant-bearing argument is a literal, a plain variable or the
# data reference itself, so that the static checks see it (design D2).

# The subscription the provider signs in to, never another one (design D16).
data "azurerm_subscription" "current" {}

# The Activity Log's Administrative, Security, Policy and Alert categories,
# sent to the environment's workspace, where they land in AzureActivity
# (365/730 days, infra/retention.json), behind activity_log_export_enabled
# (design D10; Q35, Q45; policy TAYZU_SUB_002). The target is the data
# reference written directly, which the policy reads. A diagnostic setting's
# name is unique per subscription, so the name carries the environment.
resource "azurerm_monitor_diagnostic_setting" "activity_log" {
  count = var.activity_log_export_enabled ? 1 : 0

  name                       = "tayzu-${var.environment}-activity-log"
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
