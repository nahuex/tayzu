# The email module of the TAYZU_ACS_001 self-test root (046 task 7.3): the ACS
# resource and the sender role defined at it, as infra/modules/email declares
# them. Never applied, never part of infra/.

variable "resource_group_id" {
  type = string
}

variable "communication_service_name" {
  type = string
}

resource "azapi_resource" "communication" {
  type      = "Microsoft.Communication/communicationServices@2026-03-18"
  name      = var.communication_service_name
  parent_id = var.resource_group_id
  location  = "global"

  body = {
    properties = {
      dataLocation     = "Europe"
      disableLocalAuth = true
    }
  }
}

# Pass: the real shape.
resource "azurerm_role_definition" "acs_email_sender" {
  name              = "Tayzu ACS Email Sender"
  scope             = azapi_resource.communication.id
  assignable_scopes = [azapi_resource.communication.id]

  permissions {
    actions = [
      "Microsoft.Communication/CommunicationServices/Read",
      "Microsoft.Communication/CommunicationServices/Write",
      "Microsoft.Communication/EmailServices/write",
    ]
  }
}
