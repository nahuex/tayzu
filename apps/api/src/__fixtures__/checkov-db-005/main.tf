# The self-test root of policy TAYZU_DB_005 (046 task 5.2, design D1, D4; Q7,
# Q53) and of the probes TAYZU_DB_905 and TAYZU_DB_906: high availability,
# when declared, is same-zone, and follows the root variable. The test runs it
# with `database_high_availability_enabled` true (fixture.tfvars.json) and
# false. Read by apps/api/src/infra-database.test.ts only; never applied,
# never part of infra/.

variable "database_high_availability_enabled" {
  type = bool
}

module "database" {
  source                    = "./modules/database"
  high_availability_enabled = var.database_high_availability_enabled
}

# Same-zone HA behind the root variable: passes; HA in effect only when the
# variable is on.
resource "azurerm_postgresql_flexible_server" "dynamic_same_zone" {
  name                = "dynamic-same-zone"
  location            = "northeurope"
  resource_group_name = "rg"
  version             = "18"

  dynamic "high_availability" {
    for_each = var.database_high_availability_enabled ? [1] : []
    content {
      mode = "SameZone"
    }
  }
}

# No HA at all: passes; never HA.
resource "azurerm_postgresql_flexible_server" "none" {
  name                = "none"
  location            = "northeurope"
  resource_group_name = "rg"
  version             = "18"
}

# A static same-zone block: passes; always HA, whatever the variable.
resource "azurerm_postgresql_flexible_server" "static_same_zone" {
  name                = "static-same-zone"
  location            = "northeurope"
  resource_group_name = "rg"
  version             = "18"

  high_availability {
    mode = "SameZone"
  }
}

# A dynamic same-zone block that ignores the variable: passes; always HA.
resource "azurerm_postgresql_flexible_server" "dynamic_always" {
  name                = "dynamic-always"
  location            = "northeurope"
  resource_group_name = "rg"
  version             = "18"

  dynamic "high_availability" {
    for_each = [1]
    content {
      mode = "SameZone"
    }
  }
}

# A static zone-redundant block: fails (North Europe blocks it, Q53).
resource "azurerm_postgresql_flexible_server" "static_zone_redundant" {
  name                = "static-zone-redundant"
  location            = "northeurope"
  resource_group_name = "rg"
  version             = "18"

  high_availability {
    mode = "ZoneRedundant"
  }
}

# Zone-redundant behind the variable: fails.
resource "azurerm_postgresql_flexible_server" "dynamic_zone_redundant" {
  name                = "dynamic-zone-redundant"
  location            = "northeurope"
  resource_group_name = "rg"
  version             = "18"

  dynamic "high_availability" {
    for_each = var.database_high_availability_enabled ? [1] : []
    content {
      mode = "ZoneRedundant"
    }
  }
}

# The mode read from the iterator, not declared as a literal: fails.
resource "azurerm_postgresql_flexible_server" "dynamic_mode_not_literal" {
  name                = "dynamic-mode-not-literal"
  location            = "northeurope"
  resource_group_name = "rg"
  version             = "18"

  dynamic "high_availability" {
    for_each = var.database_high_availability_enabled ? ["SameZone"] : []
    content {
      mode = high_availability.value
    }
  }
}
