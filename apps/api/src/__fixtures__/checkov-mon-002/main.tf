# The self-test root of policy TAYZU_MON_002 (046 task 8.1, design D2, D8,
# D10; Q41, Q65): the workspace keeps 365 days with local authentication off,
# and Application Insights is a workspace-based azapi component with local
# authentication off and no key exports. Read by
# apps/api/src/infra-monitoring.test.ts only; never applied, never part of
# infra/.

variable "region" {
  type = string
}

module "monitoring" {
  source   = "./modules/monitoring"
  location = var.region
}

# ---------------------------------------------------------------------------
# Workspaces.
# ---------------------------------------------------------------------------

# 365 days, local authentication off: passes.
resource "azurerm_log_analytics_workspace" "compliant" {
  name                         = "tayzu-fixture-log"
  location                     = var.region
  resource_group_name          = "rg"
  retention_in_days            = 365
  local_authentication_enabled = false
}

# 30 days: fails.
resource "azurerm_log_analytics_workspace" "retention_30_days" {
  name                         = "tayzu-fixture-log-30"
  location                     = var.region
  resource_group_name          = "rg"
  retention_in_days            = 30
  local_authentication_enabled = false
}

# Retention left to the provider's default: fails.
resource "azurerm_log_analytics_workspace" "retention_unset" {
  name                         = "tayzu-fixture-log-default"
  location                     = var.region
  resource_group_name          = "rg"
  local_authentication_enabled = false
}

# Shared-key authentication on: fails.
resource "azurerm_log_analytics_workspace" "local_auth_on" {
  name                         = "tayzu-fixture-log-shared-key"
  location                     = var.region
  resource_group_name          = "rg"
  retention_in_days            = 365
  local_authentication_enabled = true
}

# Local authentication left to the provider's default (on): fails.
resource "azurerm_log_analytics_workspace" "local_auth_unset" {
  name                = "tayzu-fixture-log-auth-default"
  location            = var.region
  resource_group_name = "rg"
  retention_in_days   = 365
}

# Only azurerm 4.x's local_authentication_disabled, which 5.14.0 no longer
# has: fails.
resource "azurerm_log_analytics_workspace" "legacy_local_auth_argument" {
  name                          = "tayzu-fixture-log-legacy"
  location                      = var.region
  resource_group_name           = "rg"
  retention_in_days             = 365
  local_authentication_disabled = true
}

# ---------------------------------------------------------------------------
# Application Insights components.
# ---------------------------------------------------------------------------

# Workspace-based, local authentication off, no export: passes.
resource "azapi_resource" "component_compliant" {
  type      = "Microsoft.Insights/components@2020-02-02"
  name      = "tayzu-fixture-appi"
  parent_id = "/subscriptions/00000000-0000-0000-0000-000000000000/resourceGroups/rg"
  location  = var.region
  body = {
    kind = "web"
    properties = {
      Application_Type    = "web"
      WorkspaceResourceId = azurerm_log_analytics_workspace.compliant.id
      DisableLocalAuth    = true
    }
  }
}

# The same with IngestionMode LogAnalytics and an export of the application
# id, which holds no key: passes.
resource "azapi_resource" "component_keyless_export" {
  type      = "Microsoft.Insights/components@2020-02-02"
  name      = "tayzu-fixture-appi-export"
  parent_id = "/subscriptions/00000000-0000-0000-0000-000000000000/resourceGroups/rg"
  location  = var.region
  body = {
    kind = "web"
    properties = {
      Application_Type    = "web"
      WorkspaceResourceId = azurerm_log_analytics_workspace.compliant.id
      DisableLocalAuth    = true
      IngestionMode       = "LogAnalytics"
    }
  }
  response_export_values = ["properties.AppId"]
}

# An azapi resource of another type: outside the policy, passes.
resource "azapi_resource" "other_type" {
  type      = "Microsoft.Relay/namespaces@2024-01-01"
  name      = "tayzu-fixture-relay"
  parent_id = "/subscriptions/00000000-0000-0000-0000-000000000000/resourceGroups/rg"
  location  = var.region
  body = {
    sku = {
      name = "Standard"
      tier = "Standard"
    }
  }
}

# Local authentication on: fails.
resource "azapi_resource" "component_local_auth_on" {
  type      = "Microsoft.Insights/components@2020-02-02"
  name      = "tayzu-fixture-appi-local-auth"
  parent_id = "/subscriptions/00000000-0000-0000-0000-000000000000/resourceGroups/rg"
  location  = var.region
  body = {
    kind = "web"
    properties = {
      Application_Type    = "web"
      WorkspaceResourceId = azurerm_log_analytics_workspace.compliant.id
      DisableLocalAuth    = false
    }
  }
}

# Local authentication left to Azure's default (on): fails.
resource "azapi_resource" "component_local_auth_unset" {
  type      = "Microsoft.Insights/components@2020-02-02"
  name      = "tayzu-fixture-appi-auth-default"
  parent_id = "/subscriptions/00000000-0000-0000-0000-000000000000/resourceGroups/rg"
  location  = var.region
  body = {
    kind = "web"
    properties = {
      Application_Type    = "web"
      WorkspaceResourceId = azurerm_log_analytics_workspace.compliant.id
    }
  }
}

# No workspace, a classic component: fails.
resource "azapi_resource" "component_classic" {
  type      = "Microsoft.Insights/components@2020-02-02"
  name      = "tayzu-fixture-appi-classic"
  parent_id = "/subscriptions/00000000-0000-0000-0000-000000000000/resourceGroups/rg"
  location  = var.region
  body = {
    kind = "web"
    properties = {
      Application_Type = "web"
      DisableLocalAuth = true
    }
  }
}

# A literal workspace id, no declared workspace: fails.
resource "azapi_resource" "component_literal_workspace" {
  type      = "Microsoft.Insights/components@2020-02-02"
  name      = "tayzu-fixture-appi-literal"
  parent_id = "/subscriptions/00000000-0000-0000-0000-000000000000/resourceGroups/rg"
  location  = var.region
  body = {
    kind = "web"
    properties = {
      Application_Type    = "web"
      WorkspaceResourceId = "/subscriptions/00000000-0000-0000-0000-000000000000/resourceGroups/rg/providers/Microsoft.OperationalInsights/workspaces/other"
      DisableLocalAuth    = true
    }
  }
}

# Ingestion into Application Insights' own store: fails.
resource "azapi_resource" "component_classic_ingestion" {
  type      = "Microsoft.Insights/components@2020-02-02"
  name      = "tayzu-fixture-appi-ingestion"
  parent_id = "/subscriptions/00000000-0000-0000-0000-000000000000/resourceGroups/rg"
  location  = var.region
  body = {
    kind = "web"
    properties = {
      Application_Type    = "web"
      WorkspaceResourceId = azurerm_log_analytics_workspace.compliant.id
      DisableLocalAuth    = true
      IngestionMode       = "ApplicationInsights"
    }
  }
}

# Exports the connection string into the state: fails.
resource "azapi_resource" "component_exports_connection_string" {
  type      = "Microsoft.Insights/components@2020-02-02"
  name      = "tayzu-fixture-appi-cs"
  parent_id = "/subscriptions/00000000-0000-0000-0000-000000000000/resourceGroups/rg"
  location  = var.region
  body = {
    kind = "web"
    properties = {
      Application_Type    = "web"
      WorkspaceResourceId = azurerm_log_analytics_workspace.compliant.id
      DisableLocalAuth    = true
    }
  }
  response_export_values = ["properties.AppId", "properties.ConnectionString"]
}

# Exports the instrumentation key through a map: fails.
resource "azapi_resource" "component_exports_key_map" {
  type      = "Microsoft.Insights/components@2020-02-02"
  name      = "tayzu-fixture-appi-key"
  parent_id = "/subscriptions/00000000-0000-0000-0000-000000000000/resourceGroups/rg"
  location  = var.region
  body = {
    kind = "web"
    properties = {
      Application_Type    = "web"
      WorkspaceResourceId = azurerm_log_analytics_workspace.compliant.id
      DisableLocalAuth    = true
    }
  }
  response_export_values = {
    key = "properties.InstrumentationKey"
  }
}

# Exports the whole response, keys included: fails.
resource "azapi_resource" "component_exports_everything" {
  type      = "Microsoft.Insights/components@2020-02-02"
  name      = "tayzu-fixture-appi-all"
  parent_id = "/subscriptions/00000000-0000-0000-0000-000000000000/resourceGroups/rg"
  location  = var.region
  body = {
    kind = "web"
    properties = {
      Application_Type    = "web"
      WorkspaceResourceId = azurerm_log_analytics_workspace.compliant.id
      DisableLocalAuth    = true
    }
  }
  response_export_values = ["*"]
}

# Exports every property, keys included: fails.
resource "azapi_resource" "component_exports_properties" {
  type      = "Microsoft.Insights/components@2020-02-02"
  name      = "tayzu-fixture-appi-properties"
  parent_id = "/subscriptions/00000000-0000-0000-0000-000000000000/resourceGroups/rg"
  location  = var.region
  body = {
    kind = "web"
    properties = {
      Application_Type    = "web"
      WorkspaceResourceId = azurerm_log_analytics_workspace.compliant.id
      DisableLocalAuth    = true
    }
  }
  response_export_values = ["properties"]
}

# The azurerm component, which stores the instrumentation key and the
# connection string in the state (task 1.2, Q41): fails.
resource "azurerm_application_insights" "azurerm_component" {
  name                          = "tayzu-fixture-appi-azurerm"
  location                      = var.region
  resource_group_name           = "rg"
  application_type              = "web"
  workspace_id                  = azurerm_log_analytics_workspace.compliant.id
  local_authentication_disabled = true
}
