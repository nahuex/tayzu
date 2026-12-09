# The self-test root of policy TAYZU_DB_004 (046 task 5.1, design D4; Q41,
# Q72): Entra and password authentication, with a group as Entra
# administrator, and of the sentinel policy TAYZU_DB_904 (the group is the
# PIM operator group, its object id from the root variable
# `operator_group_object_id`). Read by apps/api/src/infra-database.test.ts
# only; never applied, never part of infra/.

variable "operator_group_object_id" {
  type = string
}

module "database" {
  source                   = "./modules/database"
  operator_group_object_id = var.operator_group_object_id
}

# Both methods on, a group as Entra administrator from the root variable:
# passes.
resource "azurerm_postgresql_flexible_server" "entra_group" {
  name                = "entra-group"
  location            = "northeurope"
  resource_group_name = "rg"
  version             = "18"

  authentication {
    active_directory_auth_enabled = true
    password_auth_enabled         = true
    tenant_id                     = "00000000-0000-0000-0000-000000000000"
  }
}

resource "azurerm_postgresql_flexible_server_active_directory_administrator" "group" {
  server_name         = azurerm_postgresql_flexible_server.entra_group.name
  resource_group_name = "rg"
  tenant_id           = "00000000-0000-0000-0000-000000000000"
  object_id           = var.operator_group_object_id
  principal_name      = "tayzu-operators"
  principal_type      = "Group"
}

# Both methods on and no Entra administrator: fails.
resource "azurerm_postgresql_flexible_server" "no_admin" {
  name                = "no-admin"
  location            = "northeurope"
  resource_group_name = "rg"
  version             = "18"

  authentication {
    active_directory_auth_enabled = true
    password_auth_enabled         = true
    tenant_id                     = "00000000-0000-0000-0000-000000000000"
  }
}

# A user as Entra administrator: the server fails, and so does the
# administrator.
resource "azurerm_postgresql_flexible_server" "user_admin" {
  name                = "user-admin"
  location            = "northeurope"
  resource_group_name = "rg"
  version             = "18"

  authentication {
    active_directory_auth_enabled = true
    password_auth_enabled         = true
    tenant_id                     = "00000000-0000-0000-0000-000000000000"
  }
}

resource "azurerm_postgresql_flexible_server_active_directory_administrator" "user" {
  server_name         = azurerm_postgresql_flexible_server.user_admin.name
  resource_group_name = "rg"
  tenant_id           = "00000000-0000-0000-0000-000000000000"
  object_id           = var.operator_group_object_id
  principal_name      = "someone@example.com"
  principal_type      = "User"
}

# A group and a service principal as Entra administrators: the server fails.
resource "azurerm_postgresql_flexible_server" "group_and_service_principal" {
  name                = "group-and-service-principal"
  location            = "northeurope"
  resource_group_name = "rg"
  version             = "18"

  authentication {
    active_directory_auth_enabled = true
    password_auth_enabled         = true
    tenant_id                     = "00000000-0000-0000-0000-000000000000"
  }
}

resource "azurerm_postgresql_flexible_server_active_directory_administrator" "second_group" {
  server_name         = azurerm_postgresql_flexible_server.group_and_service_principal.name
  resource_group_name = "rg"
  tenant_id           = "00000000-0000-0000-0000-000000000000"
  object_id           = var.operator_group_object_id
  principal_name      = "tayzu-operators"
  principal_type      = "Group"
}

resource "azurerm_postgresql_flexible_server_active_directory_administrator" "service_principal" {
  server_name         = azurerm_postgresql_flexible_server.group_and_service_principal.name
  resource_group_name = "rg"
  tenant_id           = "00000000-0000-0000-0000-000000000000"
  object_id           = var.operator_group_object_id
  principal_name      = "tayzu-deployer"
  principal_type      = "ServicePrincipal"
}

# Entra authentication off: fails.
resource "azurerm_postgresql_flexible_server" "entra_off" {
  name                = "entra-off"
  location            = "northeurope"
  resource_group_name = "rg"
  version             = "18"

  authentication {
    active_directory_auth_enabled = false
    password_auth_enabled         = true
  }
}

resource "azurerm_postgresql_flexible_server_active_directory_administrator" "entra_off_group" {
  server_name         = azurerm_postgresql_flexible_server.entra_off.name
  resource_group_name = "rg"
  tenant_id           = "00000000-0000-0000-0000-000000000000"
  object_id           = var.operator_group_object_id
  principal_name      = "tayzu-operators"
  principal_type      = "Group"
}

# Password authentication off (the runtime roles connect with passwords):
# fails.
resource "azurerm_postgresql_flexible_server" "password_off" {
  name                = "password-off"
  location            = "northeurope"
  resource_group_name = "rg"
  version             = "18"

  authentication {
    active_directory_auth_enabled = true
    password_auth_enabled         = false
    tenant_id                     = "00000000-0000-0000-0000-000000000000"
  }
}

resource "azurerm_postgresql_flexible_server_active_directory_administrator" "password_off_group" {
  server_name         = azurerm_postgresql_flexible_server.password_off.name
  resource_group_name = "rg"
  tenant_id           = "00000000-0000-0000-0000-000000000000"
  object_id           = var.operator_group_object_id
  principal_name      = "tayzu-operators"
  principal_type      = "Group"
}

# No authentication block (the provider's default is password only): fails.
resource "azurerm_postgresql_flexible_server" "authentication_unset" {
  name                = "authentication-unset"
  location            = "northeurope"
  resource_group_name = "rg"
  version             = "18"
}

resource "azurerm_postgresql_flexible_server_active_directory_administrator" "authentication_unset_group" {
  server_name         = azurerm_postgresql_flexible_server.authentication_unset.name
  resource_group_name = "rg"
  tenant_id           = "00000000-0000-0000-0000-000000000000"
  object_id           = var.operator_group_object_id
  principal_name      = "tayzu-operators"
  principal_type      = "Group"
}

# A group whose object id is a literal: TAYZU_DB_004 passes it, the sentinel
# run of TAYZU_DB_904 fails it.
resource "azurerm_postgresql_flexible_server" "literal_group" {
  name                = "literal-group"
  location            = "northeurope"
  resource_group_name = "rg"
  version             = "18"

  authentication {
    active_directory_auth_enabled = true
    password_auth_enabled         = true
    tenant_id                     = "00000000-0000-0000-0000-000000000000"
  }
}

resource "azurerm_postgresql_flexible_server_active_directory_administrator" "literal_group" {
  server_name         = azurerm_postgresql_flexible_server.literal_group.name
  resource_group_name = "rg"
  tenant_id           = "00000000-0000-0000-0000-000000000000"
  object_id           = "tayzu-literal-group-object-id"
  principal_name      = "tayzu-operators"
  principal_type      = "Group"
}
