# The self-test root of policy TAYZU_ID_001 (046 task 7.1, design D5, D6):
# every container app and job runs under exactly one user-assigned identity.
# Read by apps/api/src/infra-identities.test.ts only, which scans it with
# fixture.tfvars.json (the gate off) and with a copy that turns the gate on.
# Never applied, never part of infra/.

variable "workload_secrets_ready" {
  type    = bool
  default = false
}

resource "azurerm_user_assigned_identity" "workload" {
  for_each            = toset(["api", "first"])
  name                = "tayzu-${each.key}-id"
  location            = "northeurope"
  resource_group_name = "rg"
}

module "containers" {
  source = "./modules/containers"

  workload_secrets_ready = var.workload_secrets_ready
  workload_identities = {
    for workload, identity in azurerm_user_assigned_identity.workload : workload => {
      id        = identity.id
      client_id = identity.client_id
    }
  }
}

# ---------------------------------------------------------------------------
# Pass: one user-assigned identity.
# ---------------------------------------------------------------------------

resource "azurerm_container_app" "user_assigned" {
  name                         = "tayzu-user-assigned"
  container_app_environment_id = "env"
  resource_group_name          = "rg"
  revision_mode                = "Single"

  identity {
    type         = "UserAssigned"
    identity_ids = [azurerm_user_assigned_identity.workload["api"].id]
  }
}

resource "azurerm_container_app_job" "user_assigned" {
  name                         = "tayzu-user-assigned-job"
  location                     = "northeurope"
  resource_group_name          = "rg"
  container_app_environment_id = "env"
  replica_timeout_in_seconds   = 1800

  identity {
    type         = "UserAssigned"
    identity_ids = [azurerm_user_assigned_identity.workload["first"].id]
  }
}

# ---------------------------------------------------------------------------
# Fail.
# ---------------------------------------------------------------------------

resource "azurerm_container_app" "no_identity" {
  name                         = "tayzu-no-identity"
  container_app_environment_id = "env"
  resource_group_name          = "rg"
  revision_mode                = "Single"
}

resource "azurerm_container_app" "system_assigned" {
  name                         = "tayzu-system-assigned"
  container_app_environment_id = "env"
  resource_group_name          = "rg"
  revision_mode                = "Single"

  identity {
    type = "SystemAssigned"
  }
}

resource "azurerm_container_app" "both_identities" {
  name                         = "tayzu-both-identities"
  container_app_environment_id = "env"
  resource_group_name          = "rg"
  revision_mode                = "Single"

  identity {
    type         = "SystemAssigned, UserAssigned"
    identity_ids = [azurerm_user_assigned_identity.workload["api"].id]
  }
}

resource "azurerm_container_app" "two_identities" {
  name                         = "tayzu-two-identities"
  container_app_environment_id = "env"
  resource_group_name          = "rg"
  revision_mode                = "Single"

  identity {
    type = "UserAssigned"
    identity_ids = [
      azurerm_user_assigned_identity.workload["api"].id,
      azurerm_user_assigned_identity.workload["first"].id,
    ]
  }
}

resource "azurerm_container_app_job" "no_identity" {
  name                         = "tayzu-no-identity-job"
  location                     = "northeurope"
  resource_group_name          = "rg"
  container_app_environment_id = "env"
  replica_timeout_in_seconds   = 1800
}

resource "azurerm_container_app_job" "system_assigned" {
  name                         = "tayzu-system-assigned-job"
  location                     = "northeurope"
  resource_group_name          = "rg"
  container_app_environment_id = "env"
  replica_timeout_in_seconds   = 1800

  identity {
    type = "SystemAssigned"
  }
}

resource "azurerm_container_app_job" "two_identities" {
  name                         = "tayzu-two-identities-job"
  location                     = "northeurope"
  resource_group_name          = "rg"
  container_app_environment_id = "env"
  replica_timeout_in_seconds   = 1800

  identity {
    type = "UserAssigned"
    identity_ids = [
      azurerm_user_assigned_identity.workload["api"].id,
      azurerm_user_assigned_identity.workload["first"].id,
    ]
  }
}
