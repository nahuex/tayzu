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

# The Defender for Cloud plans for Key Vault, open-source relational
# databases, Resource Manager and storage, at subscription scope, behind
# defender_plans_enabled (design D16; Q35; policy TAYZU_SUB_001). No sub-plan
# is pinned: D16 names none. 049 sets the variable to false when Visma's
# landing zone already manages Defender, or when both environments share one
# subscription (the plans are subscription-wide, so only one root may own them).
resource "azurerm_security_center_subscription_pricing" "key_vaults" {
  count = var.defender_plans_enabled ? 1 : 0

  tier          = "Standard"
  resource_type = "KeyVaults"
}

resource "azurerm_security_center_subscription_pricing" "open_source_databases" {
  count = var.defender_plans_enabled ? 1 : 0

  tier          = "Standard"
  resource_type = "OpenSourceRelationalDatabases"
}

resource "azurerm_security_center_subscription_pricing" "resource_manager" {
  count = var.defender_plans_enabled ? 1 : 0

  tier          = "Standard"
  resource_type = "Arm"
}

resource "azurerm_security_center_subscription_pricing" "storage" {
  count = var.defender_plans_enabled ? 1 : 0

  tier          = "Standard"
  resource_type = "StorageAccounts"
}
