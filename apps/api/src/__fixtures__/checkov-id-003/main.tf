# The self-test root of policy TAYZU_ID_003 (046 task 7.2, design D5): no
# workload identity holds Owner, Contributor, User Access Administrator or a
# role-assignment role. Read by apps/api/src/infra-identities.test.ts only,
# which scans it with fixture.tfvars.json (the gate off) and with a copy that
# turns the gate on. Never applied, never part of infra/.

variable "workload_secrets_ready" {
  type    = bool
  default = false
}

variable "operator_group_object_id" {
  type    = string
  default = "operators"
}

variable "container_instance_principal_object_id" {
  type    = string
  default = "container-instance"
}

module "identities" {
  source = "./modules/identities"

  workload_secrets_ready = var.workload_secrets_ready
}

resource "azurerm_user_assigned_identity" "api" {
  name                = "tayzu-api-id"
  location            = "northeurope"
  resource_group_name = "rg"
}

resource "azurerm_user_assigned_identity" "otel_collector" {
  name                = "tayzu-otel-collector-id"
  location            = "northeurope"
  resource_group_name = "rg"
}

# ---------------------------------------------------------------------------
# Pass.
# ---------------------------------------------------------------------------

# A narrow role to a workload identity.
resource "azurerm_role_assignment" "acr_pull" {
  scope                = "registry"
  role_definition_name = "AcrPull"
  principal_id         = azurerm_user_assigned_identity.api.principal_id
  principal_type       = "ServicePrincipal"
}

# The collector's ingestion role (Q65), by name and by its built-in id.
resource "azurerm_role_assignment" "metrics_publisher" {
  scope                = "/subscriptions/sub/resourceGroups/rg/providers/Microsoft.Insights/components/tayzu-fixture-appi"
  role_definition_name = "Monitoring Metrics Publisher"
  principal_id         = azurerm_user_assigned_identity.otel_collector.principal_id
  principal_type       = "ServicePrincipal"
}

resource "azurerm_role_assignment" "metrics_publisher_by_id" {
  scope              = "/subscriptions/sub/resourceGroups/rg/providers/Microsoft.Insights/components/tayzu-fixture-appi"
  role_definition_id = "/providers/Microsoft.Authorization/roleDefinitions/3913510d-42f4-4e42-8a64-420c390055eb"
  principal_id       = azurerm_user_assigned_identity.otel_collector.principal_id
  principal_type     = "ServicePrincipal"
}

# A resource-specific Contributor role is not the Contributor role.
resource "azurerm_role_assignment" "network_contributor" {
  scope                = "vnet"
  role_definition_name = "Network Contributor"
  principal_id         = azurerm_user_assigned_identity.api.principal_id
  principal_type       = "ServicePrincipal"
}

# A broad role to a principal that is not a workload identity: the Azure
# Container Instance service principal (D17, Q79) and the operator group.
resource "azurerm_role_assignment" "contributor_to_bootstrap_principal" {
  scope                = "relay"
  role_definition_name = "Contributor"
  principal_id         = var.container_instance_principal_object_id
  principal_type       = "ServicePrincipal"
}

resource "azurerm_role_assignment" "owner_to_group" {
  scope                = "/subscriptions/sub/resourceGroups/rg"
  role_definition_name = "Owner"
  principal_id         = var.operator_group_object_id
  principal_type       = "Group"
}

# ---------------------------------------------------------------------------
# Fail: a broad role to a workload identity.
# ---------------------------------------------------------------------------

resource "azurerm_role_assignment" "owner" {
  scope                = "/subscriptions/sub/resourceGroups/rg"
  role_definition_name = "Owner"
  principal_id         = azurerm_user_assigned_identity.api.principal_id
  principal_type       = "ServicePrincipal"
}

resource "azurerm_role_assignment" "owner_by_id" {
  scope              = "/subscriptions/sub/resourceGroups/rg"
  role_definition_id = "/providers/Microsoft.Authorization/roleDefinitions/8e3af657-a8ff-443c-a75c-2fe8c4bcb635"
  principal_id       = azurerm_user_assigned_identity.api.principal_id
  principal_type     = "ServicePrincipal"
}

resource "azurerm_role_assignment" "owner_lowercase" {
  scope                = "/subscriptions/sub/resourceGroups/rg"
  role_definition_name = "owner"
  principal_id         = azurerm_user_assigned_identity.api.principal_id
  principal_type       = "ServicePrincipal"
}

resource "azurerm_role_assignment" "contributor" {
  scope                = "/subscriptions/sub/resourceGroups/rg"
  role_definition_name = "Contributor"
  principal_id         = azurerm_user_assigned_identity.otel_collector.principal_id
  principal_type       = "ServicePrincipal"
}

resource "azurerm_role_assignment" "contributor_by_id" {
  scope              = "/subscriptions/sub/resourceGroups/rg"
  role_definition_id = "/subscriptions/sub/providers/Microsoft.Authorization/roleDefinitions/b24988ac-6180-42a0-ab88-20f7382dd24c"
  principal_id       = azurerm_user_assigned_identity.api.principal_id
  principal_type     = "ServicePrincipal"
}

resource "azurerm_role_assignment" "contributor_by_uppercase_id" {
  scope              = "/subscriptions/sub/resourceGroups/rg"
  role_definition_id = "/providers/Microsoft.Authorization/roleDefinitions/B24988AC-6180-42A0-AB88-20F7382DD24C"
  principal_id       = azurerm_user_assigned_identity.api.principal_id
  principal_type     = "ServicePrincipal"
}

resource "azurerm_role_assignment" "user_access_administrator" {
  scope                = "/subscriptions/sub/resourceGroups/rg"
  role_definition_name = "User Access Administrator"
  principal_id         = azurerm_user_assigned_identity.api.principal_id
  principal_type       = "ServicePrincipal"
}

resource "azurerm_role_assignment" "user_access_administrator_by_id" {
  scope              = "/subscriptions/sub/resourceGroups/rg"
  role_definition_id = "/providers/Microsoft.Authorization/roleDefinitions/18d7d88d-d35e-4fb5-a5c3-7773c20a72d9"
  principal_id       = azurerm_user_assigned_identity.api.principal_id
  principal_type     = "ServicePrincipal"
}

resource "azurerm_role_assignment" "rbac_administrator" {
  scope                = "/subscriptions/sub/resourceGroups/rg"
  role_definition_name = "Role Based Access Control Administrator"
  principal_id         = azurerm_user_assigned_identity.api.principal_id
  principal_type       = "ServicePrincipal"
}

resource "azurerm_role_assignment" "rbac_administrator_by_id" {
  scope              = "/subscriptions/sub/resourceGroups/rg"
  role_definition_id = "/providers/Microsoft.Authorization/roleDefinitions/f58310d9-a9f6-439a-9e8d-f62e7b41a168"
  principal_id       = azurerm_user_assigned_identity.api.principal_id
  principal_type     = "ServicePrincipal"
}

resource "azurerm_role_assignment" "vault_data_access_administrator" {
  scope                = "vault"
  role_definition_name = "Key Vault Data Access Administrator"
  principal_id         = azurerm_user_assigned_identity.api.principal_id
  principal_type       = "ServicePrincipal"
}

resource "azurerm_role_assignment" "vault_data_access_administrator_by_id" {
  scope              = "vault"
  role_definition_id = "/providers/Microsoft.Authorization/roleDefinitions/8b54135c-b56d-4d72-a534-26097cfdc8d8"
  principal_id       = azurerm_user_assigned_identity.api.principal_id
  principal_type     = "ServicePrincipal"
}

# A custom role named for writing role assignments.
resource "azurerm_role_assignment" "role_assignment_writer" {
  scope                = "/subscriptions/sub/resourceGroups/rg"
  role_definition_name = "Tayzu Role Assignment Writer"
  principal_id         = azurerm_user_assigned_identity.api.principal_id
  principal_type       = "ServicePrincipal"
}

# A broad role created only with the gate on: fails whatever the gate.
resource "azurerm_role_assignment" "gated_contributor" {
  count = var.workload_secrets_ready ? 1 : 0

  scope                = "/subscriptions/sub/resourceGroups/rg"
  role_definition_name = "Contributor"
  principal_id         = azurerm_user_assigned_identity.api.principal_id
  principal_type       = "ServicePrincipal"
}
