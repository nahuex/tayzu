# The self-test root of policy TAYZU_ACR_001 (046 task 5.5, design D5; Q39,
# Q77): the admin user and anonymous pull off, and no token, on every
# registry; of the fixture probe TAYZU_ACR_901 (a Standard registry with a
# public endpoint, named tayzu<environment>acr from the root); and of the
# seven built-in checks of Q77 that a Standard registry with a public
# endpoint fails unless skipped inline. Read by
# apps/api/src/infra-registry.test.ts only; never applied, never part of
# infra/.

variable "environment" {
  type = string
}

# The layout of the real root: the registry in the identities module, its
# name passed from the root. Passes TAYZU_ACR_001 and TAYZU_ACR_901, and the
# seven skips keep the built-in checks from failing it.
module "identities" {
  source        = "./modules/identities"
  registry_name = "tayzu${var.environment}acr"
}

# Compliant, with the seven skips, but a literal name: passes TAYZU_ACR_001,
# fails TAYZU_ACR_901 (the name does not follow the environment).
resource "azurerm_container_registry" "literal_name" {
  #checkov:skip=CKV_AZURE_139:Fixture: the public endpoint of Q39.
  #checkov:skip=CKV_AZURE_233:Fixture: zone redundancy is Premium only (Q77).
  #checkov:skip=CKV_AZURE_237:Fixture: dedicated data endpoints are Premium only (Q77).
  #checkov:skip=CKV_AZURE_167:Fixture: the retention of untagged manifests is Premium only (Q77).
  #checkov:skip=CKV_AZURE_165:Fixture: geo-replication is Premium only (Q77).
  #checkov:skip=CKV_AZURE_164:Fixture: content trust is Premium only (Q77).
  #checkov:skip=CKV_AZURE_166:Fixture: quarantine is Premium only (Q77).
  name                          = "tayzusandboxacr"
  resource_group_name           = "rg"
  location                      = "northeurope"
  sku                           = "Standard"
  admin_enabled                 = false
  anonymous_pull_enabled        = false
  public_network_access_enabled = true
}

# Compliant and with no skip: passes TAYZU_ACR_001, and fails each of the
# seven built-in checks of Q77.
resource "azurerm_container_registry" "no_skips" {
  name                          = "tayzu${var.environment}acr"
  resource_group_name           = "rg"
  location                      = "northeurope"
  sku                           = "Standard"
  admin_enabled                 = false
  anonymous_pull_enabled        = false
  public_network_access_enabled = true
}

# The admin user on: fails TAYZU_ACR_001.
resource "azurerm_container_registry" "admin_on" {
  name                          = "tayzu${var.environment}acr"
  resource_group_name           = "rg"
  location                      = "northeurope"
  sku                           = "Standard"
  admin_enabled                 = true
  anonymous_pull_enabled        = false
  public_network_access_enabled = true
}

# The admin user left to the provider's default: fails TAYZU_ACR_001.
resource "azurerm_container_registry" "admin_unset" {
  name                          = "tayzu${var.environment}acr"
  resource_group_name           = "rg"
  location                      = "northeurope"
  sku                           = "Standard"
  anonymous_pull_enabled        = false
  public_network_access_enabled = true
}

# Anonymous pull on: fails TAYZU_ACR_001.
resource "azurerm_container_registry" "anonymous_pull_on" {
  name                          = "tayzu${var.environment}acr"
  resource_group_name           = "rg"
  location                      = "northeurope"
  sku                           = "Standard"
  admin_enabled                 = false
  anonymous_pull_enabled        = true
  public_network_access_enabled = true
}

# Anonymous pull left to the provider's default: fails TAYZU_ACR_001.
resource "azurerm_container_registry" "anonymous_pull_unset" {
  name                          = "tayzu${var.environment}acr"
  resource_group_name           = "rg"
  location                      = "northeurope"
  sku                           = "Standard"
  admin_enabled                 = false
  public_network_access_enabled = true
}

# Both off, but a repository-scoped token (a password credential) through a
# scope map: the registry fails TAYZU_ACR_001.
resource "azurerm_container_registry" "with_token" {
  name                          = "tayzu${var.environment}acr"
  resource_group_name           = "rg"
  location                      = "northeurope"
  sku                           = "Standard"
  admin_enabled                 = false
  anonymous_pull_enabled        = false
  public_network_access_enabled = true
}

resource "azurerm_container_registry_scope_map" "with_token" {
  name                    = "pull"
  container_registry_name = azurerm_container_registry.with_token.name
  resource_group_name     = "rg"
  actions                 = ["repositories/api/content/read"]
}

resource "azurerm_container_registry_token" "with_token" {
  name                    = "pull"
  container_registry_name = azurerm_container_registry.with_token.name
  resource_group_name     = "rg"
  scope_map_id            = azurerm_container_registry_scope_map.with_token.id
}

# Both off, but a scope map on the registry: fails TAYZU_ACR_001.
resource "azurerm_container_registry" "with_scope_map" {
  name                          = "tayzu${var.environment}acr"
  resource_group_name           = "rg"
  location                      = "northeurope"
  sku                           = "Standard"
  admin_enabled                 = false
  anonymous_pull_enabled        = false
  public_network_access_enabled = true
}

resource "azurerm_container_registry_scope_map" "with_scope_map" {
  name                    = "pull"
  container_registry_name = azurerm_container_registry.with_scope_map.name
  resource_group_name     = "rg"
  actions                 = ["repositories/api/content/read"]
}

# Premium: passes TAYZU_ACR_001, fails TAYZU_ACR_901 (D5 and Q39 name
# Standard).
resource "azurerm_container_registry" "premium" {
  name                          = "tayzu${var.environment}acr"
  resource_group_name           = "rg"
  location                      = "northeurope"
  sku                           = "Premium"
  admin_enabled                 = false
  anonymous_pull_enabled        = false
  public_network_access_enabled = true
}

# No public endpoint: passes TAYZU_ACR_001, fails TAYZU_ACR_901 (Q39: the
# GitHub-hosted runners push over the public endpoint).
resource "azurerm_container_registry" "private" {
  name                          = "tayzu${var.environment}acr"
  resource_group_name           = "rg"
  location                      = "northeurope"
  sku                           = "Standard"
  admin_enabled                 = false
  anonymous_pull_enabled        = false
  public_network_access_enabled = false
}

# The public endpoint left to the provider's default: fails TAYZU_ACR_901.
resource "azurerm_container_registry" "public_access_unset" {
  name                   = "tayzu${var.environment}acr"
  resource_group_name    = "rg"
  location               = "northeurope"
  sku                    = "Standard"
  admin_enabled          = false
  anonymous_pull_enabled = false
}
