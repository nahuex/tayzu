# The self-test root of policy TAYZU_DB_003 (046 task 5.1, design D4; B5,
# Q7): 7-day backups and no geo-redundant backup. Read by
# apps/api/src/infra-database.test.ts only; never applied, never part of
# infra/.

# 7 days, geo-redundant backup off: passes.
resource "azurerm_postgresql_flexible_server" "seven_days" {
  name                         = "seven-days"
  location                     = "northeurope"
  resource_group_name          = "rg"
  version                      = "18"
  backup_retention_days        = 7
  geo_redundant_backup_enabled = false
}

# 35 days: fails.
resource "azurerm_postgresql_flexible_server" "thirty_five_days" {
  name                         = "thirty-five-days"
  location                     = "northeurope"
  resource_group_name          = "rg"
  version                      = "18"
  backup_retention_days        = 35
  geo_redundant_backup_enabled = false
}

# The retention left to Azure's default: fails.
resource "azurerm_postgresql_flexible_server" "retention_unset" {
  name                         = "retention-unset"
  location                     = "northeurope"
  resource_group_name          = "rg"
  version                      = "18"
  geo_redundant_backup_enabled = false
}

# Geo-redundant backup on: fails.
resource "azurerm_postgresql_flexible_server" "geo_redundant" {
  name                         = "geo-redundant"
  location                     = "northeurope"
  resource_group_name          = "rg"
  version                      = "18"
  backup_retention_days        = 7
  geo_redundant_backup_enabled = true
}

# Geo-redundant backup left to the provider's default: fails.
resource "azurerm_postgresql_flexible_server" "geo_redundant_unset" {
  name                  = "geo-redundant-unset"
  location              = "northeurope"
  resource_group_name   = "rg"
  version               = "18"
  backup_retention_days = 7
}
