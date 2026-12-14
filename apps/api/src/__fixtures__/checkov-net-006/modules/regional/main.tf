# A module of the TAYZU_NET_006 self-test root: its region arrives as an input.

variable "location" {
  type = string
}

# Takes its location from the input the root sets to var.region: passes.
resource "azurerm_virtual_network" "from_input" {
  name                = "vnet-from-input"
  location            = var.location
  resource_group_name = "rg-from-region"
  address_space       = ["10.0.0.0/16"]
}

# A literal region inside a module: fails.
resource "azurerm_virtual_network" "literal_other" {
  name                = "vnet-literal-other"
  location            = "westeurope"
  resource_group_name = "rg-from-region"
  address_space       = ["10.1.0.0/16"]
}

# Resolved decision Q89 inside a module (the email module's shape): a global
# Communication azapi_resource passes, another azapi type with "global" fails.
resource "azapi_resource" "global_communication_service" {
  type      = "Microsoft.Communication/communicationServices@2026-03-18"
  name      = "acs-global-in-module"
  parent_id = "resource-group"
  location  = "global"
}

resource "azapi_resource" "global_storage_account" {
  type      = "Microsoft.Storage/storageAccounts@2023-05-01"
  name      = "stglobalinmodule"
  parent_id = "resource-group"
  location  = "global"
}
