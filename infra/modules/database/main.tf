# The `database` module of design D1 (046): the environment's PostgreSQL
# Flexible Server, its server parameters and its Entra administrator (design
# D4; Q7, Q41, Q45, Q53, Q72). The server, its configurations and its
# administrator are in one module because Checkov makes no connection across
# modules (policies TAYZU_DB_002, TAYZU_DB_004 and TAYZU_DB_006), and the
# server's diagnostic setting is here for the same reason (design D10;
# policy TAYZU_MON_003). Every invariant-bearing argument is a literal or a
# plain variable, so that the static checks see it (design D2).

data "azurerm_client_config" "current" {}

# The private DNS zone of the server's private access, linked to the VNET
# (design D4; policy TAYZU_NET_005).
resource "azurerm_private_dns_zone" "database" {
  name                = "${var.server_name}.private.postgres.database.azure.com"
  resource_group_name = var.resource_group_name
}

resource "azurerm_private_dns_zone_virtual_network_link" "database" {
  name                 = "database"
  private_dns_zone_id  = azurerm_private_dns_zone.database.id
  virtual_network_id   = var.virtual_network_id
  registration_enabled = false
}

resource "azurerm_postgresql_flexible_server" "this" {
  #checkov:skip=CKV_AZURE_136:Geo-redundant backup is off by design (046 design D4, Q7: "no geo-redundant backup").
  #checkov:skip=CKV2_AZURE_57:Private access is VNET integration in the delegated database subnet, not a private endpoint (046 design D4, Q70).
  name                = var.server_name
  location            = var.location
  resource_group_name = var.resource_group_name

  # Major 18 (ADR-0024), General Purpose (Q7; the SKU from task 1.2).
  version  = "18"
  sku_name = var.sku_name

  # 32 GiB, the smallest size, grown by Azure before the disk fills.
  storage_mb        = 32768
  auto_grow_enabled = true

  # Private access only, in the network module's delegated subnet (design D4,
  # Q70; policy TAYZU_DB_001).
  delegated_subnet_id           = var.delegated_subnet_id
  private_dns_zone_id           = azurerm_private_dns_zone.database.id
  public_network_access_enabled = false

  # B5, Q7: 7-day backups, never geo-redundant (policy TAYZU_DB_003).
  backup_retention_days        = 7
  geo_redundant_backup_enabled = false

  # Entra for the operator group, passwords for the runtime roles (design D4;
  # policy TAYZU_DB_004).
  authentication {
    active_directory_auth_enabled = true
    password_auth_enabled         = true
    tenant_id                     = data.azurerm_client_config.current.tenant_id
  }

  # Write-only: OpenTofu stores it as null in the state (design D2 "What the
  # state holds", Q41; task 1.2; policy TAYZU_DB_007). A rotation is a
  # reviewed change of the version.
  administrator_login               = "tayzu_admin"
  administrator_password_wo         = var.administrator_password
  administrator_password_wo_version = 1

  # Same-zone HA when the environment has it, declared explicitly because North
  # Europe blocks new zone-redundant deployments (design D4, Q53; policy
  # TAYZU_DB_005).
  dynamic "high_availability" {
    for_each = var.high_availability_enabled ? [1] : []
    content {
      mode = "SameZone"
    }
  }

  # Azure refuses a server whose private DNS zone is not yet linked to its
  # VNET.
  depends_on = [azurerm_private_dns_zone_virtual_network_link.database]
}

# The server parameters of design D4 (B4, Q45; policies TAYZU_DB_002 and
# TAYZU_DB_006), one resource each so that every name is a literal.
resource "azurerm_postgresql_flexible_server_configuration" "require_secure_transport" {
  name      = "require_secure_transport"
  server_id = azurerm_postgresql_flexible_server.this.id
  value     = "on"
}

# pg_trgm is the only extension the migrations create
# (packages/db/migrations/0015_catalog_entity_search.sql).
resource "azurerm_postgresql_flexible_server_configuration" "azure_extensions" {
  name      = "azure.extensions"
  server_id = azurerm_postgresql_flexible_server.this.id
  value     = "PG_TRGM"
}

resource "azurerm_postgresql_flexible_server_configuration" "log_connections" {
  name      = "log_connections"
  server_id = azurerm_postgresql_flexible_server.this.id
  value     = "on"
}

resource "azurerm_postgresql_flexible_server_configuration" "log_disconnections" {
  name      = "log_disconnections"
  server_id = azurerm_postgresql_flexible_server.this.id
  value     = "on"
}

# An error never logs its DETAIL, which quotes the whole row it refused, with
# session tokens and personal data (049 Q36; policy TAYZU_DB_008).
resource "azurerm_postgresql_flexible_server_configuration" "log_error_verbosity" {
  name      = "log_error_verbosity"
  server_id = azurerm_postgresql_flexible_server.this.id
  value     = "terse"
}

# The server's logs, the connection logging above included (D4), to the
# environment's workspace (design D10; Q45; policy TAYZU_MON_003).
# PostgreSQLLogs has the resource-specific table PGSQLServerLogs, so the
# setting is Dedicated, and that table is kept at 365/730 days (Q56 keeps
# AzureDiagnostics for Front Door only).
resource "azurerm_monitor_diagnostic_setting" "server" {
  name                           = "tayzu-logs"
  target_resource_id             = azurerm_postgresql_flexible_server.this.id
  log_analytics_workspace_id     = var.log_analytics_workspace_id
  log_analytics_destination_type = "Dedicated"

  enabled_log {
    category = "PostgreSQLLogs"
  }
}

# The PIM operator group, the server's only Entra administrator (design D4,
# Q72). principal_name is the PostgreSQL role of the group.
resource "azurerm_postgresql_flexible_server_active_directory_administrator" "operator_group" {
  server_name         = azurerm_postgresql_flexible_server.this.name
  resource_group_name = var.resource_group_name
  tenant_id           = data.azurerm_client_config.current.tenant_id
  object_id           = var.operator_group_object_id
  principal_name      = "tayzu-operators"
  principal_type      = "Group"
}
