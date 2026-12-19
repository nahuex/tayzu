# A `database` module for the TAYZU_DB_004 self-test: the server and its
# Entra administrator in one module, the PIM operator group's object id (Q72)
# from an input the root feeds with its variable, as infra/modules/database
# does. Never applied, never part of infra/.

variable "operator_group_object_id" {
  type = string
}

resource "azurerm_postgresql_flexible_server" "this" {
  name                = "tayzu-db-module"
  location            = "northeurope"
  resource_group_name = "rg"
  version             = "18"

  authentication {
    active_directory_auth_enabled = true
    password_auth_enabled         = true
    tenant_id                     = "00000000-0000-0000-0000-000000000000"
  }
}

resource "azurerm_postgresql_flexible_server_active_directory_administrator" "this" {
  server_name         = azurerm_postgresql_flexible_server.this.name
  resource_group_name = "rg"
  tenant_id           = "00000000-0000-0000-0000-000000000000"
  object_id           = var.operator_group_object_id
  principal_name      = "tayzu-operators"
  principal_type      = "Group"
}
