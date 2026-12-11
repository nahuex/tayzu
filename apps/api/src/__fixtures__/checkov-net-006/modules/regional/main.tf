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
