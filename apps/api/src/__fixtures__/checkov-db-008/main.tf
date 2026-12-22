# The self-test root of policy TAYZU_DB_008 (049 task 3.7, design Q36): the
# server's log never quotes a row. Read by apps/api/src/infra-database.test.ts
# only; never applied, never part of infra/.

resource "azurerm_postgresql_flexible_server" "this" {
  name                = "tayzu-db"
  location            = "northeurope"
  resource_group_name = "rg"
  version             = "18"
}

# terse: passes.
resource "azurerm_postgresql_flexible_server_configuration" "terse" {
  name      = "log_error_verbosity"
  server_id = azurerm_postgresql_flexible_server.this.id
  value     = "terse"
}

# A configuration of another name: passes (outside this policy).
resource "azurerm_postgresql_flexible_server_configuration" "unrelated" {
  name      = "require_secure_transport"
  server_id = azurerm_postgresql_flexible_server.this.id
  value     = "on"
}

# No value: fails.
resource "azurerm_postgresql_flexible_server_configuration" "no_value" {
  name      = "log_error_verbosity"
  server_id = azurerm_postgresql_flexible_server.this.id
}

# default, which logs the row: fails.
resource "azurerm_postgresql_flexible_server_configuration" "default" {
  name      = "log_error_verbosity"
  server_id = azurerm_postgresql_flexible_server.this.id
  value     = "default"
}

# verbose: fails.
resource "azurerm_postgresql_flexible_server_configuration" "verbose" {
  name      = "log_error_verbosity"
  server_id = azurerm_postgresql_flexible_server.this.id
  value     = "verbose"
}

# A server the IaC does not declare: fails.
resource "azurerm_postgresql_flexible_server_configuration" "literal_server" {
  name      = "log_error_verbosity"
  server_id = "/subscriptions/0/resourceGroups/rg/providers/Microsoft.DBforPostgreSQL/flexibleServers/other"
  value     = "terse"
}
