# A `database` module for the TAYZU_DB_007 self-test: the write-only
# password from an ephemeral input the root feeds with its own ephemeral
# variable. Never applied, never part of infra/.

variable "administrator_password" {
  type      = string
  ephemeral = true
  sensitive = true
}

resource "azurerm_postgresql_flexible_server" "this" {
  name                              = "tayzu-db-module"
  location                          = "northeurope"
  resource_group_name               = "rg"
  version                           = "18"
  administrator_login               = "tayzu_admin"
  administrator_password_wo         = var.administrator_password
  administrator_password_wo_version = 1
}
