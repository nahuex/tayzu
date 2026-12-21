# The self-test root of policy TAYZU_ACS_001 (046 task 7.3, design D5, Q55):
# the Tayzu ACS Email Sender role holds only the three documented send
# actions and is assignable only at the ACS resource. Read by
# apps/api/src/infra-email.test.ts only. Never applied, never part of infra/.

variable "environment" {
  type = string
}

data "azurerm_resource_group" "environment" {
  name = "tayzu-${var.environment}"
}

locals {
  resource_group_id = "/subscriptions/sub/resourceGroups/rg"
  sender_actions = [
    "Microsoft.Communication/CommunicationServices/Read",
    "Microsoft.Communication/CommunicationServices/Write",
    "Microsoft.Communication/EmailServices/write",
  ]
}

# The real shape: the email module declares the ACS resource and defines the
# role at it.
module "email" {
  source = "./modules/email"

  resource_group_id          = data.azurerm_resource_group.environment.id
  communication_service_name = "tayzu-${var.environment}-acs"
}

resource "azapi_resource" "communication" {
  type      = "Microsoft.Communication/communicationServices@2026-03-18"
  name      = "tayzu-fixture-acs"
  parent_id = local.resource_group_id
  location  = "global"

  body = {
    properties = {
      dataLocation     = "Europe"
      disableLocalAuth = true
    }
  }
}

resource "azapi_resource" "relay" {
  type      = "Microsoft.Relay/namespaces@2024-01-01"
  name      = "tayzu-fixture-relay"
  parent_id = local.resource_group_id
  location  = "northeurope"

  body = {
    sku = {
      name = "Standard"
      tier = "Standard"
    }
  }
}

# ---------------------------------------------------------------------------
# Pass.
# ---------------------------------------------------------------------------

# The three actions at the ACS resource, with an empty not_actions.
resource "azurerm_role_definition" "sender" {
  name              = "Tayzu ACS Email Sender"
  scope             = azapi_resource.communication.id
  assignable_scopes = [azapi_resource.communication.id]

  permissions {
    actions     = local.sender_actions
    not_actions = []
  }
}

# Another role, with no Microsoft.Communication action.
resource "azurerm_role_definition" "other_role" {
  name              = "Tayzu Job Starter"
  scope             = local.resource_group_id
  assignable_scopes = [local.resource_group_id]

  permissions {
    actions = ["Microsoft.App/jobs/read", "Microsoft.App/jobs/start/action"]
  }
}

# ---------------------------------------------------------------------------
# Fail.
# ---------------------------------------------------------------------------

# A fourth action: the ACS keys.
resource "azurerm_role_definition" "extra_action" {
  name              = "Tayzu ACS Email Sender"
  scope             = azapi_resource.communication.id
  assignable_scopes = [azapi_resource.communication.id]

  permissions {
    actions = concat(local.sender_actions, ["Microsoft.Communication/CommunicationServices/listKeys/action"])
  }
}

# A fourth action in a second permissions block.
resource "azurerm_role_definition" "extra_action_second_block" {
  name              = "Tayzu ACS Email Sender"
  scope             = azapi_resource.communication.id
  assignable_scopes = [azapi_resource.communication.id]

  permissions {
    actions = local.sender_actions
  }

  permissions {
    actions = ["Microsoft.Communication/EmailServices/read"]
  }
}

# Every Communication operation.
resource "azurerm_role_definition" "wildcard" {
  name              = "Tayzu ACS Email Sender"
  scope             = azapi_resource.communication.id
  assignable_scopes = [azapi_resource.communication.id]

  permissions {
    actions = ["Microsoft.Communication/*"]
  }
}

# One documented action is missing.
resource "azurerm_role_definition" "missing_action" {
  name              = "Tayzu ACS Email Sender"
  scope             = azapi_resource.communication.id
  assignable_scopes = [azapi_resource.communication.id]

  permissions {
    actions = [
      "Microsoft.Communication/CommunicationServices/Read",
      "Microsoft.Communication/EmailServices/write",
    ]
  }
}

# A data action besides the three.
resource "azurerm_role_definition" "data_action" {
  name              = "Tayzu ACS Email Sender"
  scope             = azapi_resource.communication.id
  assignable_scopes = [azapi_resource.communication.id]

  permissions {
    actions      = local.sender_actions
    data_actions = ["Microsoft.Communication/CommunicationServices/Chat/action"]
  }
}

# Defined and assignable at the resource group.
resource "azurerm_role_definition" "resource_group_scope" {
  name              = "Tayzu ACS Email Sender"
  scope             = local.resource_group_id
  assignable_scopes = [local.resource_group_id]

  permissions {
    actions = local.sender_actions
  }
}

# Defined at the ACS resource but also assignable at the resource group.
resource "azurerm_role_definition" "resource_group_assignable" {
  name              = "Tayzu ACS Email Sender"
  scope             = azapi_resource.communication.id
  assignable_scopes = [azapi_resource.communication.id, local.resource_group_id]

  permissions {
    actions = local.sender_actions
  }
}

# Defined at another azapi resource, the relay.
resource "azurerm_role_definition" "relay_scope" {
  name              = "Tayzu ACS Email Sender"
  scope             = azapi_resource.relay.id
  assignable_scopes = [azapi_resource.relay.id]

  permissions {
    actions = local.sender_actions
  }
}

# A second role that reaches ACS under another name.
resource "azurerm_role_definition" "second_acs_role" {
  name              = "Tayzu ACS Administrator"
  scope             = azapi_resource.communication.id
  assignable_scopes = [azapi_resource.communication.id]

  permissions {
    actions = ["Microsoft.Communication/CommunicationServices/listKeys/action"]
  }
}

# Another role whose wildcard covers Microsoft.Communication.
resource "azurerm_role_definition" "other_role_wildcard" {
  name              = "Tayzu Everything"
  scope             = local.resource_group_id
  assignable_scopes = [local.resource_group_id]

  permissions {
    actions = ["*"]
  }
}
