# The self-test root of policy TAYZU_DB_006 (046 task 5.1, design D4, D10;
# Q45): the server's configurations log connections and disconnections. Read
# by apps/api/src/infra-database.test.ts only; never applied, never part of
# infra/.

resource "azurerm_postgresql_flexible_server" "this" {
  name                = "tayzu-db"
  location            = "northeurope"
  resource_group_name = "rg"
  version             = "18"
}

# log_connections on: passes.
resource "azurerm_postgresql_flexible_server_configuration" "log_connections" {
  name      = "log_connections"
  server_id = azurerm_postgresql_flexible_server.this.id
  value     = "on"
}

# log_disconnections on: passes.
resource "azurerm_postgresql_flexible_server_configuration" "log_disconnections" {
  name      = "log_disconnections"
  server_id = azurerm_postgresql_flexible_server.this.id
  value     = "on"
}

# A configuration of another name: passes (outside this policy).
resource "azurerm_postgresql_flexible_server_configuration" "unrelated" {
  name      = "require_secure_transport"
  server_id = azurerm_postgresql_flexible_server.this.id
  value     = "on"
}

# log_connections off: fails.
resource "azurerm_postgresql_flexible_server_configuration" "log_connections_off" {
  name      = "log_connections"
  server_id = azurerm_postgresql_flexible_server.this.id
  value     = "off"
}

# log_disconnections off: fails.
resource "azurerm_postgresql_flexible_server_configuration" "log_disconnections_off" {
  name      = "log_disconnections"
  server_id = azurerm_postgresql_flexible_server.this.id
  value     = "off"
}

# log_connections on a server the IaC does not declare: fails.
resource "azurerm_postgresql_flexible_server_configuration" "log_connections_literal_server" {
  name      = "log_connections"
  server_id = "/subscriptions/0/resourceGroups/rg/providers/Microsoft.DBforPostgreSQL/flexibleServers/other"
  value     = "on"
}
