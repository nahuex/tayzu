# The self-test root of policy TAYZU_ACR_002 (046 task 5.5, design D5; Q39,
# Q46, Q75, Q76): AcrPush only on the registry, to a service principal that
# is not a workload identity; of the sentinel policy TAYZU_ACR_902 (its
# principal from the root variable `release_identity_principal_id`); and of
# the count of AcrPush assignments ("its one push assignment"). Read by
# apps/api/src/infra-registry.test.ts only; never applied, never part of
# infra/.

variable "release_identity_principal_id" {
  type = string
}

variable "maintenance_identity_principal_id" {
  type = string
}

# The layout of the real root: the registry, the workload identities and
# every role assignment on the registry in one module, with exactly one
# AcrPush assignment.
module "identities" {
  source                            = "./modules/identities"
  release_identity_principal_id     = var.release_identity_principal_id
  maintenance_identity_principal_id = var.maintenance_identity_principal_id
}

resource "azurerm_container_registry" "shared" {
  name                          = "tayzufixtureacr"
  resource_group_name           = "rg"
  location                      = "northeurope"
  sku                           = "Standard"
  admin_enabled                 = false
  anonymous_pull_enabled        = false
  public_network_access_enabled = true
}

resource "azurerm_user_assigned_identity" "workload" {
  name                = "tayzu-api-id"
  resource_group_name = "rg"
  location            = "northeurope"
}

# AcrPush on the registry to the release identity's variable: passes
# TAYZU_ACR_002 and TAYZU_ACR_902; a second push assignment, which only the
# count catches.
resource "azurerm_role_assignment" "second_push" {
  scope                = azurerm_container_registry.shared.id
  role_definition_name = "AcrPush"
  principal_id         = var.release_identity_principal_id
  principal_type       = "ServicePrincipal"
}

# Two more AcrPush assignments through for_each, each passing both policies:
# only the count catches them.
resource "azurerm_role_assignment" "push_for_each" {
  for_each             = toset(["first", "second"])
  scope                = azurerm_container_registry.shared.id
  role_definition_name = "AcrPush"
  principal_id         = var.release_identity_principal_id
  principal_type       = "ServicePrincipal"
}

# AcrPush to a literal principal: passes TAYZU_ACR_002 alone (a value check
# cannot see "from the variable"), fails TAYZU_ACR_902.
resource "azurerm_role_assignment" "push_to_literal" {
  scope                = azurerm_container_registry.shared.id
  role_definition_name = "AcrPush"
  principal_id         = "tayzu-literal-principal"
  principal_type       = "ServicePrincipal"
}

# AcrPush to the maintenance identity: passes TAYZU_ACR_002 alone, fails
# TAYZU_ACR_902 (another principal).
resource "azurerm_role_assignment" "push_to_maintenance" {
  scope                = azurerm_container_registry.shared.id
  role_definition_name = "AcrPush"
  principal_id         = var.maintenance_identity_principal_id
  principal_type       = "ServicePrincipal"
}

# AcrPush to a workload identity: fails TAYZU_ACR_002 (the workloads only
# pull).
resource "azurerm_role_assignment" "push_to_workload_identity" {
  scope                = azurerm_container_registry.shared.id
  role_definition_name = "AcrPush"
  principal_id         = azurerm_user_assigned_identity.workload.principal_id
  principal_type       = "ServicePrincipal"
}

# AcrPush on the resource group instead of the registry: fails TAYZU_ACR_002.
resource "azurerm_role_assignment" "push_on_resource_group" {
  scope                = "/subscriptions/sub/resourceGroups/rg"
  role_definition_name = "AcrPush"
  principal_id         = var.release_identity_principal_id
  principal_type       = "ServicePrincipal"
}

# AcrPush to a user: fails TAYZU_ACR_002.
resource "azurerm_role_assignment" "push_to_user" {
  scope                = azurerm_container_registry.shared.id
  role_definition_name = "AcrPush"
  principal_id         = var.release_identity_principal_id
  principal_type       = "User"
}

# AcrPush with the principal type left out: fails TAYZU_ACR_002.
resource "azurerm_role_assignment" "push_principal_type_unset" {
  scope                = azurerm_container_registry.shared.id
  role_definition_name = "AcrPush"
  principal_id         = var.release_identity_principal_id
}

# Not an AcrPush assignment (a pull by the workload identity): passes
# TAYZU_ACR_002 and TAYZU_ACR_902, and is not counted.
resource "azurerm_role_assignment" "pull" {
  scope                = azurerm_container_registry.shared.id
  role_definition_name = "AcrPull"
  principal_id         = azurerm_user_assigned_identity.workload.principal_id
  principal_type       = "ServicePrincipal"
}
