# The self-test root of policy TAYZU_OPS_003 (046 task 5.6, design D5, D17;
# Q47, Q79, Q80, Q82): only D17's grants on the operator path, the operator group
# from `operator_group_object_id` and the Azure Container Instance service
# principal from `container_instance_principal_object_id`; and of the
# sentinel policy TAYZU_OPS_903 (both principals follow their variables).
# Read by apps/api/src/infra-operator.test.ts only; never applied, never part
# of infra/.

variable "operator_group_object_id" {
  type = string
}

variable "container_instance_principal_object_id" {
  type = string
}

# Another principal's variable (for example the release identity's).
variable "other_principal_id" {
  type = string
}

module "network" {
  source = "./modules/network"
}

# The layout of the real root: D17's six assignments in the operator module.
module "operator" {
  source                                 = "./modules/operator"
  location                               = "northeurope"
  resource_group_name                    = "rg"
  resource_group_id                      = "/subscriptions/0/resourceGroups/rg"
  cloud_shell_subnet_id                  = module.network.cloud_shell_subnet_id
  private_endpoint_subnet_id             = module.network.private_endpoints_subnet_id
  virtual_network_id                     = module.network.virtual_network_id
  operator_group_object_id               = var.operator_group_object_id
  container_instance_principal_object_id = var.container_instance_principal_object_id
}

resource "azurerm_network_profile" "root" {
  name                = "np-root"
  location            = "northeurope"
  resource_group_name = "rg"

  container_network_interface {
    name = "cloud-shell"

    ip_configuration {
      name      = "cloud-shell"
      subnet_id = module.network.cloud_shell_subnet_id
    }
  }
}

# The Cloud Shell relay's address in the operator module is
# `azapi_resource.relay` (Q82); this one has the same.
resource "azapi_resource" "relay" {
  type      = "Microsoft.Relay/namespaces@2024-01-01"
  name      = "tayzu-root-relay"
  parent_id = "/subscriptions/0/resourceGroups/rg"
  location  = "northeurope"

  body = {
    sku = {
      name = "Standard"
      tier = "Standard"
    }
  }
}

# Another azapi relay, not the operator path's: a role on it is outside the
# policy.
resource "azapi_resource" "other_relay" {
  type      = "Microsoft.Relay/namespaces@2024-01-01"
  name      = "tayzu-other-relay"
  parent_id = "/subscriptions/0/resourceGroups/rg"
  location  = "northeurope"

  body = {
    sku = {
      name = "Standard"
      tier = "Standard"
    }
  }
}

# The Cloud Shell storage account's address in the operator module is
# `azapi_resource.storage`; this one has the same.
resource "azapi_resource" "storage" {
  type      = "Microsoft.Storage/storageAccounts@2025-06-01"
  name      = "tayzurootshell"
  parent_id = "/subscriptions/0/resourceGroups/rg"
  location  = "northeurope"

  body = {
    kind = "StorageV2"
    sku = {
      name = "Standard_ZRS"
    }
    properties = {
      publicNetworkAccess = "Disabled"
    }
  }
}

resource "azurerm_container_registry" "other" {
  name                          = "tayzufixtureacr"
  resource_group_name           = "rg"
  location                      = "northeurope"
  sku                           = "Standard"
  admin_enabled                 = false
  anonymous_pull_enabled        = false
  public_network_access_enabled = true
}

resource "azurerm_virtual_network" "other" {
  name                = "other-vnet"
  location            = "northeurope"
  resource_group_name = "rg"
  address_space       = ["10.30.0.0/16"]
}

# ---- D17's grants at the root: pass ----

# The operator group, Reader on the network profile: passes.
resource "azurerm_role_assignment" "group_reader_profile" {
  scope                = azurerm_network_profile.root.id
  role_definition_name = "Reader"
  principal_id         = var.operator_group_object_id
  principal_type       = "Group"
}

# The operator group, Reader on the relay: passes.
resource "azurerm_role_assignment" "group_reader_relay" {
  scope                = azapi_resource.relay.id
  role_definition_name = "Reader"
  principal_id         = var.operator_group_object_id
  principal_type       = "Group"
}

# The operator group, the key operator role on the storage account: passes.
resource "azurerm_role_assignment" "group_key_operator_storage" {
  scope                = azapi_resource.storage.id
  role_definition_name = "Storage Account Key Operator Service Role"
  principal_id         = var.operator_group_object_id
  principal_type       = "Group"
}

# The container instance principal, Network Contributor on the VNET: passes.
resource "azurerm_role_assignment" "aci_network_contributor_vnet" {
  scope                = module.network.virtual_network_id
  role_definition_name = "Network Contributor"
  principal_id         = var.container_instance_principal_object_id
  principal_type       = "ServicePrincipal"
}

# The container instance principal, Network Contributor on the profile:
# passes.
resource "azurerm_role_assignment" "aci_network_contributor_profile" {
  scope                = azurerm_network_profile.root.id
  role_definition_name = "Network Contributor"
  principal_id         = var.container_instance_principal_object_id
  principal_type       = "ServicePrincipal"
}

# The container instance principal, Contributor on the relay: passes.
resource "azurerm_role_assignment" "aci_contributor_relay" {
  scope                = azapi_resource.relay.id
  role_definition_name = "Contributor"
  principal_id         = var.container_instance_principal_object_id
  principal_type       = "ServicePrincipal"
}

# ---- Outside the operator path: pass ----

# Another principal on another resource: passes.
resource "azurerm_role_assignment" "other_on_registry" {
  scope                = azurerm_container_registry.other.id
  role_definition_name = "AcrPull"
  principal_id         = var.other_principal_id
  principal_type       = "ServicePrincipal"
}

# The operator group with another role on another resource (as the ACS
# sender role of D5): passes.
resource "azurerm_role_assignment" "group_on_registry" {
  scope                = azurerm_container_registry.other.id
  role_definition_name = "Reader"
  principal_id         = var.operator_group_object_id
  principal_type       = "Group"
}

# Another principal on another relay, not the operator path's (the test
# asserts the root has one relay): passes.
resource "azurerm_role_assignment" "other_on_other_relay" {
  scope                = azapi_resource.other_relay.id
  role_definition_name = "Contributor"
  principal_id         = var.other_principal_id
  principal_type       = "ServicePrincipal"
}

# The operator group on the VNET, which is not a Cloud Shell resource:
# passes.
resource "azurerm_role_assignment" "group_reader_vnet" {
  scope                = module.network.virtual_network_id
  role_definition_name = "Reader"
  principal_id         = var.operator_group_object_id
  principal_type       = "Group"
}

# ---- On the operator path, not D17's: fail ----

# A user, not the group: fails.
resource "azurerm_role_assignment" "user_reader_relay" {
  scope                = azapi_resource.relay.id
  role_definition_name = "Reader"
  principal_id         = var.operator_group_object_id
  principal_type       = "User"
}

# The principal type left out: fails.
resource "azurerm_role_assignment" "group_type_unset_relay" {
  scope                = azapi_resource.relay.id
  role_definition_name = "Reader"
  principal_id         = var.operator_group_object_id
}

# The operator group as Contributor on the relay: fails.
resource "azurerm_role_assignment" "group_contributor_relay" {
  scope                = azapi_resource.relay.id
  role_definition_name = "Contributor"
  principal_id         = var.operator_group_object_id
  principal_type       = "Group"
}

# The operator group as Owner of the network profile: fails.
resource "azurerm_role_assignment" "group_owner_profile" {
  scope                = azurerm_network_profile.root.id
  role_definition_name = "Owner"
  principal_id         = var.operator_group_object_id
  principal_type       = "Group"
}

# Reader on the storage account, which only the key operator role may be:
# fails.
resource "azurerm_role_assignment" "group_reader_storage" {
  scope                = azapi_resource.storage.id
  role_definition_name = "Reader"
  principal_id         = var.operator_group_object_id
  principal_type       = "Group"
}

# The key operator role on the relay: fails.
resource "azurerm_role_assignment" "group_key_operator_relay" {
  scope                = azapi_resource.relay.id
  role_definition_name = "Storage Account Key Operator Service Role"
  principal_id         = var.operator_group_object_id
  principal_type       = "Group"
}

# A literal group principal: fails.
resource "azurerm_role_assignment" "group_literal_principal_relay" {
  scope                = azapi_resource.relay.id
  role_definition_name = "Reader"
  principal_id         = "tayzu-literal-group"
  principal_type       = "Group"
}

# A group read from another variable: fails.
resource "azurerm_role_assignment" "group_other_variable_relay" {
  scope                = azapi_resource.relay.id
  role_definition_name = "Reader"
  principal_id         = var.other_principal_id
  principal_type       = "Group"
}

# A role given by role_definition_id only: fails.
resource "azurerm_role_assignment" "group_role_id_relay" {
  scope              = azapi_resource.relay.id
  role_definition_id = "/subscriptions/0/providers/Microsoft.Authorization/roleDefinitions/acdd72a7-3385-48ef-bd42-f606fba81ae7"
  principal_id       = var.operator_group_object_id
  principal_type     = "Group"
}

# Another service principal on the network profile: fails.
resource "azurerm_role_assignment" "other_reader_profile" {
  scope                = azurerm_network_profile.root.id
  role_definition_name = "Reader"
  principal_id         = var.other_principal_id
  principal_type       = "ServicePrincipal"
}

# The container instance principal as Network Contributor on the relay:
# fails.
resource "azurerm_role_assignment" "aci_network_contributor_relay" {
  scope                = azapi_resource.relay.id
  role_definition_name = "Network Contributor"
  principal_id         = var.container_instance_principal_object_id
  principal_type       = "ServicePrincipal"
}

# The container instance principal as Contributor on the profile: fails.
resource "azurerm_role_assignment" "aci_contributor_profile" {
  scope                = azurerm_network_profile.root.id
  role_definition_name = "Contributor"
  principal_id         = var.container_instance_principal_object_id
  principal_type       = "ServicePrincipal"
}

# The container instance principal on the storage account: fails.
resource "azurerm_role_assignment" "aci_key_operator_storage" {
  scope                = azapi_resource.storage.id
  role_definition_name = "Storage Account Key Operator Service Role"
  principal_id         = var.container_instance_principal_object_id
  principal_type       = "ServicePrincipal"
}

# The container instance principal typed Group: fails.
resource "azurerm_role_assignment" "aci_group_type_profile" {
  scope                = azurerm_network_profile.root.id
  role_definition_name = "Network Contributor"
  principal_id         = var.container_instance_principal_object_id
  principal_type       = "Group"
}

# ---- The container instance principal elsewhere: fail ----

# Contributor on the VNET, not Network Contributor: fails.
resource "azurerm_role_assignment" "aci_contributor_vnet" {
  scope                = module.network.virtual_network_id
  role_definition_name = "Contributor"
  principal_id         = var.container_instance_principal_object_id
  principal_type       = "ServicePrincipal"
}

# Network Contributor on another VNET: fails.
resource "azurerm_role_assignment" "aci_network_contributor_other_vnet" {
  scope                = azurerm_virtual_network.other.id
  role_definition_name = "Network Contributor"
  principal_id         = var.container_instance_principal_object_id
  principal_type       = "ServicePrincipal"
}

# A role on the registry: fails.
resource "azurerm_role_assignment" "aci_on_registry" {
  scope                = azurerm_container_registry.other.id
  role_definition_name = "AcrPull"
  principal_id         = var.container_instance_principal_object_id
  principal_type       = "ServicePrincipal"
}
