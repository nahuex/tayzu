# The self-test root of policy TAYZU_ID_002 (046 task 7.1, design D5): every
# Key Vault Secrets User assignment is scoped to one secret, never to the
# vault, and is given to a workload identity. Read by
# apps/api/src/infra-identities.test.ts only, which scans it with
# fixture.tfvars.json (the gate off) and with a copy that turns the gate on.
# Never applied, never part of infra/.

variable "workload_secrets_ready" {
  type    = bool
  default = false
}

variable "key_vault_id" {
  type    = string
  default = "/subscriptions/sub/resourceGroups/rg/providers/Microsoft.KeyVault/vaults/tayzu-fixture-kv"
}

variable "operator_group_object_id" {
  type    = string
  default = "operators"
}

module "identities" {
  source = "./modules/identities"

  workload_secrets_ready = var.workload_secrets_ready
  key_vault_id           = var.key_vault_id
}

resource "azurerm_key_vault" "this" {
  name                       = "tayzu-fixture-kv"
  location                   = "northeurope"
  resource_group_name        = "rg"
  tenant_id                  = "tenant"
  sku_name                   = "standard"
  rbac_authorization_enabled = true
}

resource "azurerm_user_assigned_identity" "api" {
  name                = "tayzu-api-id"
  location            = "northeurope"
  resource_group_name = "rg"
}

# ---------------------------------------------------------------------------
# Pass.
# ---------------------------------------------------------------------------

# One secret, by the vault's id and the secret's name.
resource "azurerm_role_assignment" "one_secret" {
  scope                = "${azurerm_key_vault.this.id}/secrets/database-url"
  role_definition_name = "Key Vault Secrets User"
  principal_id         = azurerm_user_assigned_identity.api.principal_id
  principal_type       = "ServicePrincipal"
}

# One secret, the role by its built-in id.
resource "azurerm_role_assignment" "one_secret_by_id" {
  scope              = "${var.key_vault_id}/secrets/database-url"
  role_definition_id = "/providers/Microsoft.Authorization/roleDefinitions/4633458b-17de-408a-b874-0445c86b69e6"
  principal_id       = azurerm_user_assigned_identity.api.principal_id
  principal_type     = "ServicePrincipal"
}

# Not a secret role: this policy does not grade it.
resource "azurerm_role_assignment" "acr_pull" {
  scope                = "registry"
  role_definition_name = "AcrPull"
  principal_id         = azurerm_user_assigned_identity.api.principal_id
  principal_type       = "ServicePrincipal"
}

# A vault-level role that reads no secret value.
resource "azurerm_role_assignment" "vault_reader" {
  scope                = azurerm_key_vault.this.id
  role_definition_name = "Key Vault Reader"
  principal_id         = azurerm_user_assigned_identity.api.principal_id
  principal_type       = "ServicePrincipal"
}

# ---------------------------------------------------------------------------
# Fail.
# ---------------------------------------------------------------------------

# The vault itself.
resource "azurerm_role_assignment" "on_vault" {
  scope                = azurerm_key_vault.this.id
  role_definition_name = "Key Vault Secrets User"
  principal_id         = azurerm_user_assigned_identity.api.principal_id
  principal_type       = "ServicePrincipal"
}

# The vault, by a variable.
resource "azurerm_role_assignment" "on_vault_variable" {
  scope                = var.key_vault_id
  role_definition_name = "Key Vault Secrets User"
  principal_id         = azurerm_user_assigned_identity.api.principal_id
  principal_type       = "ServicePrincipal"
}

# The vault, the role by its built-in id.
resource "azurerm_role_assignment" "on_vault_by_id" {
  scope              = azurerm_key_vault.this.id
  role_definition_id = "/providers/Microsoft.Authorization/roleDefinitions/4633458b-17de-408a-b874-0445c86b69e6"
  principal_id       = azurerm_user_assigned_identity.api.principal_id
  principal_type     = "ServicePrincipal"
}

# The resource group: every vault in it.
resource "azurerm_role_assignment" "on_resource_group" {
  scope                = "/subscriptions/sub/resourceGroups/rg"
  role_definition_name = "Key Vault Secrets User"
  principal_id         = azurerm_user_assigned_identity.api.principal_id
  principal_type       = "ServicePrincipal"
}

# The secrets collection, not one secret.
resource "azurerm_role_assignment" "on_secrets_collection" {
  scope                = "${var.key_vault_id}/secrets"
  role_definition_name = "Key Vault Secrets User"
  principal_id         = azurerm_user_assigned_identity.api.principal_id
  principal_type       = "ServicePrincipal"
}

# One version of a secret: the reference is versionless (design D4).
resource "azurerm_role_assignment" "on_secret_version" {
  scope                = "${var.key_vault_id}/secrets/database-url/0123456789abcdef"
  role_definition_name = "Key Vault Secrets User"
  principal_id         = azurerm_user_assigned_identity.api.principal_id
  principal_type       = "ServicePrincipal"
}

# A principal that is not a workload identity.
resource "azurerm_role_assignment" "to_group" {
  scope                = "${var.key_vault_id}/secrets/database-url"
  role_definition_name = "Key Vault Secrets User"
  principal_id         = var.operator_group_object_id
  principal_type       = "Group"
}

# The principal type left out.
resource "azurerm_role_assignment" "principal_type_unset" {
  scope                = "${var.key_vault_id}/secrets/database-url"
  role_definition_name = "Key Vault Secrets User"
  principal_id         = azurerm_user_assigned_identity.api.principal_id
}

# A vault-wide secret role to a workload identity, by name and by id.
resource "azurerm_role_assignment" "secrets_officer" {
  scope                = azurerm_key_vault.this.id
  role_definition_name = "Key Vault Secrets Officer"
  principal_id         = azurerm_user_assigned_identity.api.principal_id
  principal_type       = "ServicePrincipal"
}

resource "azurerm_role_assignment" "secrets_officer_by_id" {
  scope              = "${var.key_vault_id}/secrets/database-url"
  role_definition_id = "/providers/Microsoft.Authorization/roleDefinitions/b86a8fe4-44ce-4948-aee5-eccb2c155cd7"
  principal_id       = azurerm_user_assigned_identity.api.principal_id
  principal_type     = "ServicePrincipal"
}

resource "azurerm_role_assignment" "vault_administrator" {
  scope                = azurerm_key_vault.this.id
  role_definition_name = "Key Vault Administrator"
  principal_id         = azurerm_user_assigned_identity.api.principal_id
  principal_type       = "ServicePrincipal"
}

resource "azurerm_role_assignment" "vault_administrator_by_id" {
  scope              = azurerm_key_vault.this.id
  role_definition_id = "/providers/Microsoft.Authorization/roleDefinitions/00482a5a-887f-4fb3-b363-3b7fe8e74483"
  principal_id       = azurerm_user_assigned_identity.api.principal_id
  principal_type     = "ServicePrincipal"
}

# A gated read whose scope is the vault: fails whatever the gate.
resource "azurerm_role_assignment" "gated_on_vault" {
  count = var.workload_secrets_ready ? 1 : 0

  scope                = var.key_vault_id
  role_definition_name = "Key Vault Secrets User"
  principal_id         = azurerm_user_assigned_identity.api.principal_id
  principal_type       = "ServicePrincipal"
}
