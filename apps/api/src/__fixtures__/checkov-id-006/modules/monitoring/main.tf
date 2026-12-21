# The monitoring module of the TAYZU_ID_006 self-test (046 task 10a.5, design
# D19; Q93, Q96, Q101): the workspace, the orphan marker reader role defined
# and assignable at it, and the role's one assignment to the check job's
# identity behind the secrets gate, in the shape infra/ is expected to declare
# them. Never applied, never part of infra/.

variable "environment" {
  type = string
}

variable "workload_secrets_ready" {
  type = bool
}

variable "orphan_check_principal_id" {
  type = string
}

resource "azurerm_log_analytics_workspace" "this" {
  name                         = "tayzu-${var.environment}-log"
  location                     = "northeurope"
  resource_group_name          = "rg"
  sku                          = "PerGB2018"
  retention_in_days            = 365
  local_authentication_enabled = false
}

# Passes: the expected shape, its id Q93's derivation, its assignment gated
# as the other workload role assignments are.
resource "azurerm_role_definition" "orphan_marker_reader" {
  role_definition_id = uuidv5("url", "https://tayzu.dev/${var.environment}/role/orphan-marker-reader")

  name              = "Tayzu Orphan Marker Reader"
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

resource "azurerm_role_assignment" "orphan_marker_reader" {
  count = var.workload_secrets_ready ? 1 : 0

  scope              = azurerm_log_analytics_workspace.this.id
  role_definition_id = azurerm_role_definition.orphan_marker_reader.role_definition_resource_id
  principal_id       = var.orphan_check_principal_id
  principal_type     = "ServicePrincipal"
}

# Fails: the same, gated, with a second table the check does not read.
resource "azurerm_role_definition" "gated_extra_table" {
  count = var.workload_secrets_ready ? 1 : 0

  name              = "Tayzu Orphan Marker Reader"
  scope             = azurerm_log_analytics_workspace.this.id
  assignable_scopes = [azurerm_log_analytics_workspace.this.id]

  permissions {
    actions = [
      "Microsoft.OperationalInsights/workspaces/read",
      "Microsoft.OperationalInsights/workspaces/query/read",
      "Microsoft.OperationalInsights/workspaces/query/AppTraces/read",
      "Microsoft.OperationalInsights/workspaces/query/AppRequests/read",
    ]
  }
}
