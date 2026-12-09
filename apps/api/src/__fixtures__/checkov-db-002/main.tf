# The self-test root of policy TAYZU_DB_002 (046 task 5.1, design D4; B4):
# the server's configurations require secure transport and allow exactly the
# pg_trgm extension. Read by apps/api/src/infra-database.test.ts only; never
# applied, never part of infra/.

resource "azurerm_postgresql_flexible_server" "this" {
  name                = "tayzu-db"
  location            = "northeurope"
  resource_group_name = "rg"
  version             = "18"
}

# require_secure_transport on: passes.
resource "azurerm_postgresql_flexible_server_configuration" "secure_transport" {
  name      = "require_secure_transport"
  server_id = azurerm_postgresql_flexible_server.this.id
  value     = "on"
}

# azure.extensions allowing PG_TRGM: passes.
resource "azurerm_postgresql_flexible_server_configuration" "extensions" {
  name      = "azure.extensions"
  server_id = azurerm_postgresql_flexible_server.this.id
  value     = "PG_TRGM"
}

# The same in lower case (the parameter is case-insensitive): passes.
resource "azurerm_postgresql_flexible_server_configuration" "extensions_lower_case" {
  name      = "azure.extensions"
  server_id = azurerm_postgresql_flexible_server.this.id
  value     = "pg_trgm"
}

# A configuration of another name: passes (outside this policy).
resource "azurerm_postgresql_flexible_server_configuration" "unrelated" {
  name      = "log_min_duration_statement"
  server_id = azurerm_postgresql_flexible_server.this.id
  value     = "1000"
}

# require_secure_transport off: fails.
resource "azurerm_postgresql_flexible_server_configuration" "secure_transport_off" {
  name      = "require_secure_transport"
  server_id = azurerm_postgresql_flexible_server.this.id
  value     = "off"
}

# require_secure_transport on a server the IaC does not declare: fails.
resource "azurerm_postgresql_flexible_server_configuration" "secure_transport_literal_server" {
  name      = "require_secure_transport"
  server_id = "/subscriptions/0/resourceGroups/rg/providers/Microsoft.DBforPostgreSQL/flexibleServers/other"
  value     = "on"
}

# azure.extensions without pg_trgm: fails.
resource "azurerm_postgresql_flexible_server_configuration" "extensions_without_trgm" {
  name      = "azure.extensions"
  server_id = azurerm_postgresql_flexible_server.this.id
  value     = "CITEXT"
}

# azure.extensions allowing pg_trgm and another extension: fails (the
# allow-list is exactly PG_TRGM, D4).
resource "azurerm_postgresql_flexible_server_configuration" "extensions_extra" {
  name      = "azure.extensions"
  server_id = azurerm_postgresql_flexible_server.this.id
  value     = "PG_TRGM,PGCRYPTO"
}

# azure.extensions empty: fails.
resource "azurerm_postgresql_flexible_server_configuration" "extensions_empty" {
  name      = "azure.extensions"
  server_id = azurerm_postgresql_flexible_server.this.id
  value     = ""
}
