# The self-test root of policy TAYZU_MON_003 (046 task 8.2, design D10; Q41,
# Q45, Q56): Front Door, the Container Apps environment, the database server
# and the key vault each send their required log categories to the
# workspace. Read by apps/api/src/infra-monitoring.test.ts only; never
# applied, never part of infra/.
#
# The targets and their settings share this module, because Checkov connects
# a setting to its target only within one module. The workspace id is a
# variable, as the root builds it for the real modules (the setting and the
# workspace are in different modules there).

variable "region" {
  type = string
}

variable "workspace_id" {
  type = string
}

module "platform" {
  source       = "./modules/platform"
  location     = var.region
  workspace_id = var.workspace_id
}

data "azurerm_subscription" "current" {}

# ---- The targets ----

resource "azurerm_cdn_frontdoor_profile" "edge" {
  name                = "tayzu-edge"
  resource_group_name = "rg"
  sku_name            = "Premium_AzureFrontDoor"
}

resource "azurerm_postgresql_flexible_server" "database" {
  name                = "tayzu-fixture-postgres"
  location            = var.region
  resource_group_name = "rg"
  version             = "18"
  sku_name            = "GP_Standard_D2ds_v5"
}

resource "azurerm_key_vault" "vault" {
  name                = "tayzu-fixture-kv"
  location            = var.region
  resource_group_name = "rg"
  tenant_id           = "00000000-0000-0000-0000-000000000000"
  sku_name            = "standard"
}

resource "azurerm_storage_account" "other" {
  name                     = "tayzufixtureother"
  location                 = var.region
  resource_group_name      = "rg"
  account_tier             = "Standard"
  account_replication_type = "LRS"
}

# ---- The Container Apps environment ----

# azure-monitor, no workspace on the environment itself: passes.
resource "azurerm_container_app_environment" "compliant" {
  name                = "tayzu-environment"
  location            = var.region
  resource_group_name = "rg"
  logs_destination    = "azure-monitor"
}

# log-analytics wires the workspace through its shared key (Q41): fails.
resource "azurerm_container_app_environment" "log_analytics" {
  name                       = "tayzu-environment-log-analytics"
  location                   = var.region
  resource_group_name        = "rg"
  logs_destination           = "log-analytics"
  log_analytics_workspace_id = var.workspace_id
}

# No destination: the logs are only streamed, never stored: fails.
resource "azurerm_container_app_environment" "streamed_only" {
  name                = "tayzu-environment-streamed"
  location            = var.region
  resource_group_name = "rg"
}

# ---- Front Door (Q56: AzureDiagnostics) ----

# The three categories, the destination type left to AzureDiagnostics: passes.
resource "azurerm_monitor_diagnostic_setting" "frontdoor_compliant" {
  name                       = "frontdoor-compliant"
  target_resource_id         = azurerm_cdn_frontdoor_profile.edge.id
  log_analytics_workspace_id = var.workspace_id

  enabled_log {
    category = "FrontDoorAccessLog"
  }
  enabled_log {
    category = "FrontDoorHealthProbeLog"
  }
  enabled_log {
    category = "FrontDoorWebApplicationFirewallLog"
  }
}

# The same with AzureDiagnostics declared and a metric: passes.
resource "azurerm_monitor_diagnostic_setting" "frontdoor_azure_diagnostics" {
  name                           = "frontdoor-azure-diagnostics"
  target_resource_id             = azurerm_cdn_frontdoor_profile.edge.id
  log_analytics_workspace_id     = var.workspace_id
  log_analytics_destination_type = "AzureDiagnostics"

  enabled_log {
    category = "FrontDoorWebApplicationFirewallLog"
  }
  enabled_log {
    category = "FrontDoorAccessLog"
  }
  enabled_log {
    category = "FrontDoorHealthProbeLog"
  }
  enabled_metric {
    category = "AllMetrics"
  }
}

# No WAF log (G5): fails.
resource "azurerm_monitor_diagnostic_setting" "frontdoor_no_waf" {
  name                       = "frontdoor-no-waf"
  target_resource_id         = azurerm_cdn_frontdoor_profile.edge.id
  log_analytics_workspace_id = var.workspace_id

  enabled_log {
    category = "FrontDoorAccessLog"
  }
  enabled_log {
    category = "FrontDoorHealthProbeLog"
  }
}

# Dedicated: Front Door Premium has no resource-specific table (Q56): fails.
resource "azurerm_monitor_diagnostic_setting" "frontdoor_dedicated" {
  name                           = "frontdoor-dedicated"
  target_resource_id             = azurerm_cdn_frontdoor_profile.edge.id
  log_analytics_workspace_id     = var.workspace_id
  log_analytics_destination_type = "Dedicated"

  enabled_log {
    category = "FrontDoorAccessLog"
  }
  enabled_log {
    category = "FrontDoorHealthProbeLog"
  }
  enabled_log {
    category = "FrontDoorWebApplicationFirewallLog"
  }
}

# A category group instead of named categories: fails.
resource "azurerm_monitor_diagnostic_setting" "frontdoor_category_group" {
  name                       = "frontdoor-category-group"
  target_resource_id         = azurerm_cdn_frontdoor_profile.edge.id
  log_analytics_workspace_id = var.workspace_id

  enabled_log {
    category_group = "allLogs"
  }
}

# The categories, but to a storage account, not to a workspace: fails.
resource "azurerm_monitor_diagnostic_setting" "frontdoor_no_workspace" {
  name               = "frontdoor-no-workspace"
  target_resource_id = azurerm_cdn_frontdoor_profile.edge.id
  storage_account_id = azurerm_storage_account.other.id

  enabled_log {
    category = "FrontDoorAccessLog"
  }
  enabled_log {
    category = "FrontDoorHealthProbeLog"
  }
  enabled_log {
    category = "FrontDoorWebApplicationFirewallLog"
  }
}

# ---- The Container Apps environment's setting (resource-specific) ----

# Both categories, Dedicated: passes.
resource "azurerm_monitor_diagnostic_setting" "environment_compliant" {
  name                           = "environment-compliant"
  target_resource_id             = azurerm_container_app_environment.compliant.id
  log_analytics_workspace_id     = var.workspace_id
  log_analytics_destination_type = "Dedicated"

  enabled_log {
    category = "ContainerAppConsoleLogs"
  }
  enabled_log {
    category = "ContainerAppSystemLogs"
  }
}

# No system logs: fails.
resource "azurerm_monitor_diagnostic_setting" "environment_no_system_logs" {
  name                           = "environment-no-system-logs"
  target_resource_id             = azurerm_container_app_environment.compliant.id
  log_analytics_workspace_id     = var.workspace_id
  log_analytics_destination_type = "Dedicated"

  enabled_log {
    category = "ContainerAppConsoleLogs"
  }
}

# Left to AzureDiagnostics, not the resource-specific tables: fails.
resource "azurerm_monitor_diagnostic_setting" "environment_azure_diagnostics" {
  name                       = "environment-azure-diagnostics"
  target_resource_id         = azurerm_container_app_environment.compliant.id
  log_analytics_workspace_id = var.workspace_id

  enabled_log {
    category = "ContainerAppConsoleLogs"
  }
  enabled_log {
    category = "ContainerAppSystemLogs"
  }
}

# ---- The database server (resource-specific, PGSQLServerLogs) ----

# PostgreSQLLogs, Dedicated: passes.
resource "azurerm_monitor_diagnostic_setting" "server_compliant" {
  name                           = "server-compliant"
  target_resource_id             = azurerm_postgresql_flexible_server.database.id
  log_analytics_workspace_id     = var.workspace_id
  log_analytics_destination_type = "Dedicated"

  enabled_log {
    category = "PostgreSQLLogs"
  }
}

# Only the sessions category, no server log: fails.
resource "azurerm_monitor_diagnostic_setting" "server_no_server_logs" {
  name                           = "server-no-server-logs"
  target_resource_id             = azurerm_postgresql_flexible_server.database.id
  log_analytics_workspace_id     = var.workspace_id
  log_analytics_destination_type = "Dedicated"

  enabled_log {
    category = "PostgreSQLFlexSessions"
  }
}

# AzureDiagnostics, though the server offers PGSQLServerLogs: fails.
resource "azurerm_monitor_diagnostic_setting" "server_azure_diagnostics" {
  name                           = "server-azure-diagnostics"
  target_resource_id             = azurerm_postgresql_flexible_server.database.id
  log_analytics_workspace_id     = var.workspace_id
  log_analytics_destination_type = "AzureDiagnostics"

  enabled_log {
    category = "PostgreSQLLogs"
  }
}

# ---- The key vault (resource-specific, AZKVAuditLogs) ----

# AuditEvent, Dedicated: passes.
resource "azurerm_monitor_diagnostic_setting" "vault_compliant" {
  name                           = "vault-compliant"
  target_resource_id             = azurerm_key_vault.vault.id
  log_analytics_workspace_id     = var.workspace_id
  log_analytics_destination_type = "Dedicated"

  enabled_log {
    category = "AuditEvent"
  }
}

# Only the policy evaluations, no audit log: fails.
resource "azurerm_monitor_diagnostic_setting" "vault_no_audit" {
  name                           = "vault-no-audit"
  target_resource_id             = azurerm_key_vault.vault.id
  log_analytics_workspace_id     = var.workspace_id
  log_analytics_destination_type = "Dedicated"

  enabled_log {
    category = "AzurePolicyEvaluationDetails"
  }
}

# The audit category group beside AuditEvent: fails (categories are named).
resource "azurerm_monitor_diagnostic_setting" "vault_category_group" {
  name                           = "vault-category-group"
  target_resource_id             = azurerm_key_vault.vault.id
  log_analytics_workspace_id     = var.workspace_id
  log_analytics_destination_type = "Dedicated"

  enabled_log {
    category = "AuditEvent"
  }
  enabled_log {
    category_group = "audit"
  }
}

# Left to AzureDiagnostics, though the vault offers AZKVAuditLogs: fails.
resource "azurerm_monitor_diagnostic_setting" "vault_azure_diagnostics" {
  name                       = "vault-azure-diagnostics"
  target_resource_id         = azurerm_key_vault.vault.id
  log_analytics_workspace_id = var.workspace_id

  enabled_log {
    category = "AuditEvent"
  }
}

# Front Door's categories on the vault: fails (the vault's own are required).
resource "azurerm_monitor_diagnostic_setting" "vault_wrong_categories" {
  name                           = "vault-wrong-categories"
  target_resource_id             = azurerm_key_vault.vault.id
  log_analytics_workspace_id     = var.workspace_id
  log_analytics_destination_type = "Dedicated"

  enabled_log {
    category = "FrontDoorAccessLog"
  }
  enabled_log {
    category = "FrontDoorHealthProbeLog"
  }
  enabled_log {
    category = "FrontDoorWebApplicationFirewallLog"
  }
}

# ---- Out of scope ----

# A setting on another resource: none of the four targets' requirements
# apply, so it passes.
resource "azurerm_monitor_diagnostic_setting" "other_target" {
  name                       = "other-target"
  target_resource_id         = azurerm_storage_account.other.id
  log_analytics_workspace_id = var.workspace_id

  enabled_metric {
    category = "Transaction"
  }
}

# The subscription's Activity Log (task 8.3's TAYZU_SUB_002): passes this
# policy, which does not grade it.
resource "azurerm_monitor_diagnostic_setting" "subscription" {
  name                       = "subscription"
  target_resource_id         = data.azurerm_subscription.current.id
  log_analytics_workspace_id = var.workspace_id

  enabled_log {
    category = "Administrative"
  }
}
