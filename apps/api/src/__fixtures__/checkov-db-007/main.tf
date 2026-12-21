# The self-test root of policy TAYZU_DB_007 (046 task 5.1, design D2, D4;
# Q41): the administrator password is a write-only argument from an
# ephemeral source, with a version. Read by
# apps/api/src/infra-database.test.ts only; never applied, never part of
# infra/.

variable "database_administrator_password" {
  type      = string
  ephemeral = true
  sensitive = true
}

module "database" {
  source                 = "./modules/database"
  administrator_password = var.database_administrator_password
}

ephemeral "azurerm_key_vault_secret" "administrator_password" {
  name         = "postgres-administrator-password"
  key_vault_id = "/subscriptions/0/resourceGroups/rg/providers/Microsoft.KeyVault/vaults/kv"
}

data "azurerm_key_vault_secret" "administrator_password" {
  name         = "postgres-administrator-password"
  key_vault_id = "/subscriptions/0/resourceGroups/rg/providers/Microsoft.KeyVault/vaults/kv"
}

# Write-only, from an ephemeral variable, with a version: passes.
resource "azurerm_postgresql_flexible_server" "write_only_variable" {
  name                              = "write-only-variable"
  location                          = "northeurope"
  resource_group_name               = "rg"
  version                           = "18"
  administrator_login               = "tayzu_admin"
  administrator_password_wo         = var.database_administrator_password
  administrator_password_wo_version = 1
}

# Write-only, from an ephemeral resource, with a version: passes.
resource "azurerm_postgresql_flexible_server" "write_only_ephemeral" {
  name                              = "write-only-ephemeral"
  location                          = "northeurope"
  resource_group_name               = "rg"
  version                           = "18"
  administrator_login               = "tayzu_admin"
  administrator_password_wo         = ephemeral.azurerm_key_vault_secret.administrator_password.value
  administrator_password_wo_version = 1
}

# The stored administrator_password argument: fails (it lands in the state).
resource "azurerm_postgresql_flexible_server" "stored_password" {
  name                   = "stored-password"
  location               = "northeurope"
  resource_group_name    = "rg"
  version                = "18"
  administrator_login    = "tayzu_admin"
  administrator_password = var.database_administrator_password
}

# D2's fallback, a placeholder under ignore_changes: fails (task 1.2 found the
# write-only argument, so the first branch applies).
resource "azurerm_postgresql_flexible_server" "placeholder_ignored" {
  name                   = "placeholder-ignored"
  location               = "northeurope"
  resource_group_name    = "rg"
  version                = "18"
  administrator_login    = "tayzu_admin"
  administrator_password = "reset-out-of-band-after-the-first-apply"

  lifecycle {
    ignore_changes = [administrator_password]
  }
}

# Both the stored and the write-only arguments: fails.
resource "azurerm_postgresql_flexible_server" "both_arguments" {
  name                              = "both-arguments"
  location                          = "northeurope"
  resource_group_name               = "rg"
  version                           = "18"
  administrator_login               = "tayzu_admin"
  administrator_password            = var.database_administrator_password
  administrator_password_wo         = var.database_administrator_password
  administrator_password_wo_version = 1
}

# Write-only with no version: fails.
resource "azurerm_postgresql_flexible_server" "no_version" {
  name                      = "no-version"
  location                  = "northeurope"
  resource_group_name       = "rg"
  version                   = "18"
  administrator_login       = "tayzu_admin"
  administrator_password_wo = var.database_administrator_password
}

# Write-only from a literal: fails.
resource "azurerm_postgresql_flexible_server" "literal_write_only" {
  name                              = "literal-write-only"
  location                          = "northeurope"
  resource_group_name               = "rg"
  version                           = "18"
  administrator_login               = "tayzu_admin"
  administrator_password_wo         = "not-a-real-password"
  administrator_password_wo_version = 1
}

# Write-only from a data source, which stores the secret in the state: fails.
resource "azurerm_postgresql_flexible_server" "data_source_write_only" {
  name                              = "data-source-write-only"
  location                          = "northeurope"
  resource_group_name               = "rg"
  version                           = "18"
  administrator_login               = "tayzu_admin"
  administrator_password_wo         = data.azurerm_key_vault_secret.administrator_password.value
  administrator_password_wo_version = 1
}

# No administrator password at all: fails (password authentication is on,
# design D4).
resource "azurerm_postgresql_flexible_server" "no_password" {
  name                = "no-password"
  location            = "northeurope"
  resource_group_name = "rg"
  version             = "18"
}
