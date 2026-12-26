# The self-test root of policy TAYZU_ACR_003 (046 task 5.5, design D5; Q39,
# Q46): AcrPull only to the workloads' managed identities, on the registry,
# and no role on the registry other than AcrPull and AcrPush; and of the
# fixture probe TAYZU_ACR_903 (each workload identity named
# tayzu-<workload>-id). Read by apps/api/src/infra-registry.test.ts only;
# never applied, never part of infra/.

variable "release_identity_principal_id" {
  type = string
}

# The layout of the real root, with the ten workloads of D5 and D19 and
# the two workers (004 task 9.3, 006 task 10.4).
module "identities" {
  source                        = "./modules/identities"
  release_identity_principal_id = var.release_identity_principal_id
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

# A workload identity with a D5 name: passes TAYZU_ACR_903.
resource "azurerm_user_assigned_identity" "api" {
  name                = "tayzu-api-id"
  resource_group_name = "rg"
  location            = "northeurope"
}

# An identity of no D5 workload: fails TAYZU_ACR_903.
resource "azurerm_user_assigned_identity" "misnamed" {
  name                = "tayzu-worker-id"
  resource_group_name = "rg"
  location            = "northeurope"
}

# AcrPull on the registry to a workload identity's principal: passes.
resource "azurerm_role_assignment" "pull_to_identity" {
  scope                = azurerm_container_registry.shared.id
  role_definition_name = "AcrPull"
  principal_id         = azurerm_user_assigned_identity.api.principal_id
  principal_type       = "ServicePrincipal"
}

# AcrPull to the identity's client id, not its principal: passes
# TAYZU_ACR_003 (a connection holds for any reference), and only the test's
# reading of principal_id catches it.
resource "azurerm_role_assignment" "pull_to_client_id" {
  scope                = azurerm_container_registry.shared.id
  role_definition_name = "AcrPull"
  principal_id         = azurerm_user_assigned_identity.api.client_id
  principal_type       = "ServicePrincipal"
}

# AcrPush on the registry: passes TAYZU_ACR_003 (TAYZU_ACR_002 is its rule).
resource "azurerm_role_assignment" "push_on_registry" {
  scope                = azurerm_container_registry.shared.id
  role_definition_name = "AcrPush"
  principal_id         = var.release_identity_principal_id
  principal_type       = "ServicePrincipal"
}

# A role elsewhere, to a workload identity (a secret-scoped vault role of a
# later task): not about the registry, passes.
resource "azurerm_role_assignment" "secrets_user_elsewhere" {
  scope                = "/subscriptions/sub/resourceGroups/rg/providers/Microsoft.KeyVault/vaults/kv/secrets/api"
  role_definition_name = "Key Vault Secrets User"
  principal_id         = azurerm_user_assigned_identity.api.principal_id
  principal_type       = "ServicePrincipal"
}

# AcrPull to a principal from a variable, not a workload identity: fails.
resource "azurerm_role_assignment" "pull_to_variable" {
  scope                = azurerm_container_registry.shared.id
  role_definition_name = "AcrPull"
  principal_id         = var.release_identity_principal_id
  principal_type       = "ServicePrincipal"
}

# AcrPull to a literal principal: fails.
resource "azurerm_role_assignment" "pull_to_literal" {
  scope                = azurerm_container_registry.shared.id
  role_definition_name = "AcrPull"
  principal_id         = "tayzu-literal-principal"
  principal_type       = "ServicePrincipal"
}

# AcrPull to a workload identity on the resource group instead of the
# registry: fails.
resource "azurerm_role_assignment" "pull_on_resource_group" {
  scope                = "/subscriptions/sub/resourceGroups/rg"
  role_definition_name = "AcrPull"
  principal_id         = azurerm_user_assigned_identity.api.principal_id
  principal_type       = "ServicePrincipal"
}

# AcrPull to a workload identity with the principal type left out: fails.
resource "azurerm_role_assignment" "pull_principal_type_unset" {
  scope                = azurerm_container_registry.shared.id
  role_definition_name = "AcrPull"
  principal_id         = azurerm_user_assigned_identity.api.principal_id
}

# Contributor on the registry: fails.
resource "azurerm_role_assignment" "contributor_on_registry" {
  scope                = azurerm_container_registry.shared.id
  role_definition_name = "Contributor"
  principal_id         = var.release_identity_principal_id
  principal_type       = "ServicePrincipal"
}

# Owner on the registry to a workload identity: fails.
resource "azurerm_role_assignment" "owner_on_registry" {
  scope                = azurerm_container_registry.shared.id
  role_definition_name = "Owner"
  principal_id         = azurerm_user_assigned_identity.api.principal_id
  principal_type       = "ServicePrincipal"
}

# A role on the registry given only by its definition id (Contributor's):
# fails, the role is not named.
resource "azurerm_role_assignment" "role_id_on_registry" {
  scope              = azurerm_container_registry.shared.id
  role_definition_id = "/providers/Microsoft.Authorization/roleDefinitions/b24988ac-6181-11e3-9c8a-2c5b3e0b4b4e"
  principal_id       = var.release_identity_principal_id
  principal_type     = "ServicePrincipal"
}
