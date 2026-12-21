# The self-test root of policy TAYZU_ID_006 (046 task 10a.5, design D19; Q93,
# Q96, Q101): the Tayzu Orphan Marker Reader role holds exactly the three
# actions of D19, no data action, and is assignable only at the Log Analytics
# workspace; no other role reads a Log Analytics query. Read by
# apps/api/src/infra-identities.test.ts only, which scans it with
# fixture.tfvars.json (the gate off) and with a copy that turns the gate on.
# Never applied, never part of infra/.

variable "workload_secrets_ready" {
  type    = bool
  default = false
}

# The real shape: the module that declares the workspace defines the role at
# it and assigns it to the check job's identity, behind the gate.
module "monitoring" {
  source = "./modules/monitoring"

  environment               = "fixture"
  workload_secrets_ready    = var.workload_secrets_ready
  orphan_check_principal_id = "orphan-marker-check"
}

locals {
  resource_group_id = "/subscriptions/sub/resourceGroups/rg"
}

resource "azurerm_log_analytics_workspace" "this" {
  name                         = "tayzu-fixture-log"
  location                     = "northeurope"
  resource_group_name          = "rg"
  sku                          = "PerGB2018"
  retention_in_days            = 365
  local_authentication_enabled = false
}

resource "azurerm_log_analytics_workspace" "other" {
  name                         = "tayzu-fixture-other-log"
  location                     = "northeurope"
  resource_group_name          = "rg"
  sku                          = "PerGB2018"
  retention_in_days            = 365
  local_authentication_enabled = false
}

# ---------------------------------------------------------------------------
# Passing definitions.
# ---------------------------------------------------------------------------

# The three actions, defined and assignable at the workspace.
resource "azurerm_role_definition" "reader" {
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

# The same, its actions in another order, defined at the resource group, with
# a not_action (not_actions only take away).
resource "azurerm_role_definition" "reader_reordered" {
  name              = "Tayzu Orphan Marker Reader"
  scope             = local.resource_group_id
  assignable_scopes = [azurerm_log_analytics_workspace.this.id]

  permissions {
    actions = [
      "Microsoft.OperationalInsights/workspaces/query/AppTraces/read",
      "Microsoft.OperationalInsights/workspaces/query/read",
      "Microsoft.OperationalInsights/workspaces/read",
    ]
    not_actions = ["Microsoft.OperationalInsights/workspaces/sharedKeys/action"]
  }
}

# Another role, outside Microsoft.OperationalInsights.
resource "azurerm_role_definition" "release_like" {
  name              = "Tayzu Release"
  scope             = local.resource_group_id
  assignable_scopes = [local.resource_group_id]

  permissions {
    actions = [
      "Microsoft.App/containerApps/read",
      "Microsoft.App/containerApps/write",
      "Microsoft.App/jobs/read",
      "Microsoft.App/jobs/write",
    ]
  }
}

# Another role, outside Microsoft.OperationalInsights.
resource "azurerm_role_definition" "email_like" {
  name              = "Tayzu ACS Email Sender"
  scope             = local.resource_group_id
  assignable_scopes = [local.resource_group_id]

  permissions {
    actions = [
      "Microsoft.Communication/CommunicationServices/Read",
      "Microsoft.Communication/CommunicationServices/Write",
      "Microsoft.Communication/EmailServices/write",
    ]
  }
}

# ---------------------------------------------------------------------------
# Failing definitions: the role's actions.
# ---------------------------------------------------------------------------

# A second table: the check reads AppTraces and no other table (D19).
resource "azurerm_role_definition" "extra_table" {
  name              = "Tayzu Orphan Marker Reader"
  scope             = azurerm_log_analytics_workspace.this.id
  assignable_scopes = [azurerm_log_analytics_workspace.this.id]

  permissions {
    actions = [
      "Microsoft.OperationalInsights/workspaces/read",
      "Microsoft.OperationalInsights/workspaces/query/read",
      "Microsoft.OperationalInsights/workspaces/query/AppTraces/read",
      "Microsoft.OperationalInsights/workspaces/query/AzureDiagnostics/read",
    ]
  }
}

# A fourth action in a second permissions block.
resource "azurerm_role_definition" "extra_action_second_block" {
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

  permissions {
    actions = ["Microsoft.OperationalInsights/workspaces/search/action"]
  }
}

# The workspace's shared keys.
resource "azurerm_role_definition" "shared_keys" {
  name              = "Tayzu Orphan Marker Reader"
  scope             = azurerm_log_analytics_workspace.this.id
  assignable_scopes = [azurerm_log_analytics_workspace.this.id]

  permissions {
    actions = [
      "Microsoft.OperationalInsights/workspaces/read",
      "Microsoft.OperationalInsights/workspaces/query/read",
      "Microsoft.OperationalInsights/workspaces/query/AppTraces/read",
      "Microsoft.OperationalInsights/workspaces/sharedKeys/action",
    ]
  }
}

# Every table, through a wildcard, instead of AppTraces.
resource "azurerm_role_definition" "tables_wildcard" {
  name              = "Tayzu Orphan Marker Reader"
  scope             = azurerm_log_analytics_workspace.this.id
  assignable_scopes = [azurerm_log_analytics_workspace.this.id]

  permissions {
    actions = [
      "Microsoft.OperationalInsights/workspaces/read",
      "Microsoft.OperationalInsights/workspaces/query/read",
      "Microsoft.OperationalInsights/workspaces/query/*/read",
    ]
  }
}

# The three actions and *.
resource "azurerm_role_definition" "star" {
  name              = "Tayzu Orphan Marker Reader"
  scope             = azurerm_log_analytics_workspace.this.id
  assignable_scopes = [azurerm_log_analytics_workspace.this.id]

  permissions {
    actions = [
      "Microsoft.OperationalInsights/workspaces/read",
      "Microsoft.OperationalInsights/workspaces/query/read",
      "Microsoft.OperationalInsights/workspaces/query/AppTraces/read",
      "*",
    ]
  }
}

# A data action.
resource "azurerm_role_definition" "data_action" {
  name              = "Tayzu Orphan Marker Reader"
  scope             = azurerm_log_analytics_workspace.this.id
  assignable_scopes = [azurerm_log_analytics_workspace.this.id]

  permissions {
    actions = [
      "Microsoft.OperationalInsights/workspaces/read",
      "Microsoft.OperationalInsights/workspaces/query/read",
      "Microsoft.OperationalInsights/workspaces/query/AppTraces/read",
    ]
    data_actions = ["Microsoft.OperationalInsights/workspaces/tables/data/read"]
  }
}

# No AppTraces read: the check could not run its query.
resource "azurerm_role_definition" "no_apptraces" {
  name              = "Tayzu Orphan Marker Reader"
  scope             = azurerm_log_analytics_workspace.this.id
  assignable_scopes = [azurerm_log_analytics_workspace.this.id]

  permissions {
    actions = [
      "Microsoft.OperationalInsights/workspaces/read",
      "Microsoft.OperationalInsights/workspaces/query/read",
    ]
  }
}

# No query read.
resource "azurerm_role_definition" "no_query_read" {
  name              = "Tayzu Orphan Marker Reader"
  scope             = azurerm_log_analytics_workspace.this.id
  assignable_scopes = [azurerm_log_analytics_workspace.this.id]

  permissions {
    actions = [
      "Microsoft.OperationalInsights/workspaces/read",
      "Microsoft.OperationalInsights/workspaces/query/AppTraces/read",
    ]
  }
}

# No workspace read.
resource "azurerm_role_definition" "no_workspace_read" {
  name              = "Tayzu Orphan Marker Reader"
  scope             = azurerm_log_analytics_workspace.this.id
  assignable_scopes = [azurerm_log_analytics_workspace.this.id]

  permissions {
    actions = [
      "Microsoft.OperationalInsights/workspaces/query/read",
      "Microsoft.OperationalInsights/workspaces/query/AppTraces/read",
    ]
  }
}

# The actions not spelled as D19 spells them.
resource "azurerm_role_definition" "lowercase_actions" {
  name              = "Tayzu Orphan Marker Reader"
  scope             = azurerm_log_analytics_workspace.this.id
  assignable_scopes = [azurerm_log_analytics_workspace.this.id]

  permissions {
    actions = [
      "microsoft.operationalinsights/workspaces/read",
      "microsoft.operationalinsights/workspaces/query/read",
      "microsoft.operationalinsights/workspaces/query/apptraces/read",
    ]
  }
}

# ---------------------------------------------------------------------------
# Failing definitions: the role's assignable scopes.
# ---------------------------------------------------------------------------

resource "azurerm_role_definition" "resource_group_scope" {
  name              = "Tayzu Orphan Marker Reader"
  scope             = local.resource_group_id
  assignable_scopes = [local.resource_group_id]

  permissions {
    actions = [
      "Microsoft.OperationalInsights/workspaces/read",
      "Microsoft.OperationalInsights/workspaces/query/read",
      "Microsoft.OperationalInsights/workspaces/query/AppTraces/read",
    ]
  }
}

resource "azurerm_role_definition" "resource_group_too" {
  name  = "Tayzu Orphan Marker Reader"
  scope = azurerm_log_analytics_workspace.this.id
  assignable_scopes = [
    azurerm_log_analytics_workspace.this.id,
    local.resource_group_id,
  ]

  permissions {
    actions = [
      "Microsoft.OperationalInsights/workspaces/read",
      "Microsoft.OperationalInsights/workspaces/query/read",
      "Microsoft.OperationalInsights/workspaces/query/AppTraces/read",
    ]
  }
}

resource "azurerm_role_definition" "two_workspaces" {
  name  = "Tayzu Orphan Marker Reader"
  scope = azurerm_log_analytics_workspace.this.id
  assignable_scopes = [
    azurerm_log_analytics_workspace.this.id,
    azurerm_log_analytics_workspace.other.id,
  ]

  permissions {
    actions = [
      "Microsoft.OperationalInsights/workspaces/read",
      "Microsoft.OperationalInsights/workspaces/query/read",
      "Microsoft.OperationalInsights/workspaces/query/AppTraces/read",
    ]
  }
}

# The workspace's customer id (workspace_id), which is not a resource id.
resource "azurerm_role_definition" "customer_id_scope" {
  name              = "Tayzu Orphan Marker Reader"
  scope             = azurerm_log_analytics_workspace.this.id
  assignable_scopes = [azurerm_log_analytics_workspace.this.workspace_id]

  permissions {
    actions = [
      "Microsoft.OperationalInsights/workspaces/read",
      "Microsoft.OperationalInsights/workspaces/query/read",
      "Microsoft.OperationalInsights/workspaces/query/AppTraces/read",
    ]
  }
}

# A workspace id built from a resource group id, which Checkov cannot tie to
# the workspace.
resource "azurerm_role_definition" "built_workspace_id" {
  name              = "Tayzu Orphan Marker Reader"
  scope             = local.resource_group_id
  assignable_scopes = ["${local.resource_group_id}/providers/Microsoft.OperationalInsights/workspaces/tayzu-fixture-log"]

  permissions {
    actions = [
      "Microsoft.OperationalInsights/workspaces/read",
      "Microsoft.OperationalInsights/workspaces/query/read",
      "Microsoft.OperationalInsights/workspaces/query/AppTraces/read",
    ]
  }
}

# ---------------------------------------------------------------------------
# Failing definitions: another role that reads a Log Analytics query.
# ---------------------------------------------------------------------------

resource "azurerm_role_definition" "other_query_reader" {
  name              = "Tayzu Log Reader"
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

resource "azurerm_role_definition" "other_query_lowercase" {
  name              = "Tayzu Log Reader"
  scope             = local.resource_group_id
  assignable_scopes = [local.resource_group_id]

  permissions {
    actions = ["microsoft.operationalinsights/workspaces/query/read"]
  }
}

resource "azurerm_role_definition" "other_insights_wildcard" {
  name              = "Tayzu Log Reader"
  scope             = local.resource_group_id
  assignable_scopes = [local.resource_group_id]

  permissions {
    actions = ["Microsoft.OperationalInsights/*"]
  }
}

resource "azurerm_role_definition" "other_query_wildcard" {
  name              = "Tayzu Log Reader"
  scope             = local.resource_group_id
  assignable_scopes = [local.resource_group_id]

  permissions {
    actions = ["Microsoft.OperationalInsights/workspaces/query/*"]
  }
}

resource "azurerm_role_definition" "other_star" {
  name              = "Tayzu Log Reader"
  scope             = local.resource_group_id
  assignable_scopes = [local.resource_group_id]

  permissions {
    actions = ["*"]
  }
}
