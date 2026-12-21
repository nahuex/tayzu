# A `database` module for the TAYZU_DB_005 self-test: same-zone HA behind an
# input the root feeds with its `database_high_availability_enabled`, as
# infra/modules/database does. Never applied, never part of infra/.

variable "high_availability_enabled" {
  type = bool
}

resource "azurerm_postgresql_flexible_server" "this" {
  name                = "tayzu-db-module"
  location            = "northeurope"
  resource_group_name = "rg"
  version             = "18"

  dynamic "high_availability" {
    for_each = var.high_availability_enabled ? [1] : []
    content {
      mode = "SameZone"
    }
  }
}
