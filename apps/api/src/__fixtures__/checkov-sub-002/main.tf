# The self-test root of policy TAYZU_SUB_002 (046 task 8.3, design D10, D16;
# Q35, Q45): the subscription's Activity Log sends Administrative, Security,
# Policy and Alert to the workspace. Read by
# apps/api/src/infra-subscription.test.ts only; never applied, never part of
# infra/.
#
# The module "subscription" holds the shape the real root takes: the setting
# beside its data block, counted on a variable, with the workspace id from the
# caller. The settings below grade one property each.

variable "region" {
  type = string
}

variable "workspace_id" {
  type = string
}

variable "activity_log_export_enabled" {
  type = bool
}

module "subscription" {
  source                      = "./modules/subscription"
  log_analytics_workspace_id  = var.workspace_id
  activity_log_export_enabled = var.activity_log_export_enabled
}

data "azurerm_subscription" "current" {}

data "azurerm_subscription" "other" {}

resource "azurerm_key_vault" "vault" {
  name                = "tayzu-fixture-kv"
  location            = var.region
  resource_group_name = "rg"
  tenant_id           = "00000000-0000-0000-0000-000000000000"
  sku_name            = "standard"
}

resource "azurerm_storage_account" "archive" {
  name                     = "tayzufixturearchive"
  location                 = var.region
  resource_group_name      = "rg"
  account_tier             = "Standard"
  account_replication_type = "LRS"
}

# ---- Passing ----

# The four categories, to the workspace.
resource "azurerm_monitor_diagnostic_setting" "compliant" {
  name                       = "tayzu-fixture-activity-log"
  target_resource_id         = data.azurerm_subscription.current.id
  log_analytics_workspace_id = var.workspace_id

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

# The four and more: other categories are left open.
resource "azurerm_monitor_diagnostic_setting" "extra_categories" {
  name                       = "tayzu-fixture-activity-log-extra"
  target_resource_id         = data.azurerm_subscription.current.id
  log_analytics_workspace_id = var.workspace_id

  enabled_log {
    category = "Administrative"
  }
  enabled_log {
    category = "ServiceHealth"
  }
  enabled_log {
    category = "Security"
  }
  enabled_log {
    category = "Policy"
  }
  enabled_log {
    category = "ResourceHealth"
  }
  enabled_log {
    category = "Alert"
  }
}

# A setting on another target: out of scope.
resource "azurerm_monitor_diagnostic_setting" "vault" {
  name                           = "tayzu-fixture-kv-logs"
  target_resource_id             = azurerm_key_vault.vault.id
  log_analytics_workspace_id     = var.workspace_id
  log_analytics_destination_type = "Dedicated"

  enabled_log {
    category = "AuditEvent"
  }
}

# ---- Failing ----

resource "azurerm_monitor_diagnostic_setting" "no_administrative" {
  name                       = "no-administrative"
  target_resource_id         = data.azurerm_subscription.current.id
  log_analytics_workspace_id = var.workspace_id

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

resource "azurerm_monitor_diagnostic_setting" "no_security" {
  name                       = "no-security"
  target_resource_id         = data.azurerm_subscription.current.id
  log_analytics_workspace_id = var.workspace_id

  enabled_log {
    category = "Administrative"
  }
  enabled_log {
    category = "Policy"
  }
  enabled_log {
    category = "Alert"
  }
}

resource "azurerm_monitor_diagnostic_setting" "no_policy" {
  name                       = "no-policy"
  target_resource_id         = data.azurerm_subscription.current.id
  log_analytics_workspace_id = var.workspace_id

  enabled_log {
    category = "Administrative"
  }
  enabled_log {
    category = "Security"
  }
  enabled_log {
    category = "Alert"
  }
}

resource "azurerm_monitor_diagnostic_setting" "no_alert" {
  name                       = "no-alert"
  target_resource_id         = data.azurerm_subscription.current.id
  log_analytics_workspace_id = var.workspace_id

  enabled_log {
    category = "Administrative"
  }
  enabled_log {
    category = "Security"
  }
  enabled_log {
    category = "Policy"
  }
}

# A category group instead of the named categories.
resource "azurerm_monitor_diagnostic_setting" "category_group_only" {
  name                       = "category-group-only"
  target_resource_id         = data.azurerm_subscription.current.id
  log_analytics_workspace_id = var.workspace_id

  enabled_log {
    category_group = "allLogs"
  }
}

# The four categories to a storage account, not a workspace.
resource "azurerm_monitor_diagnostic_setting" "storage_only" {
  name               = "storage-only"
  target_resource_id = data.azurerm_subscription.current.id
  storage_account_id = azurerm_storage_account.archive.id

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

# Any data block label is the subscription: this one lacks Policy and Alert.
resource "azurerm_monitor_diagnostic_setting" "other_label_incomplete" {
  name                       = "other-label-incomplete"
  target_resource_id         = data.azurerm_subscription.other.id
  log_analytics_workspace_id = var.workspace_id

  enabled_log {
    category = "Administrative"
  }
  enabled_log {
    category = "Security"
  }
}
