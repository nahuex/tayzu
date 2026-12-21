# A `containers` module for the TAYZU_APP_005 self-test, as
# infra/modules/containers declares the collector app: gated on the secrets,
# its identity and Key Vault references from a manifest entry, its variables
# rendered by dynamic blocks like the real one. Never applied, never part of
# infra/.

variable "otel_collector_image" {
  type    = string
  default = null
}

variable "workload_secrets_ready" {
  type    = bool
  default = false
}

variable "workload_identities" {
  type = map(object({
    id        = string
    client_id = string
  }))
  default = {}
}

variable "registry_login_server" {
  type    = string
  default = "registry.example.test"
}

variable "vault_uri" {
  type    = string
  default = "https://vault.example.test/"
}

locals {
  collector = {
    identity = "otel-collector"
    env      = [{ name = "OTEL_SERVICE_NAME", value = "tayzu-otel-collector" }]
    secrets = [{
      name           = "APPLICATIONINSIGHTS_CONNECTION_STRING"
      keyVaultSecret = "applicationinsights-connection-string"
    }]
  }
}

# One replica, its own identity, the HTTPS ingress restricted to the two
# subnets: passes.
resource "azurerm_container_app" "otel_collector" {
  count = var.workload_secrets_ready ? 1 : 0

  name                         = "tayzu-otel-collector"
  container_app_environment_id = "env"
  resource_group_name          = "rg"
  revision_mode                = "Single"
  workload_profile_name        = "Consumption"

  identity {
    type         = "UserAssigned"
    identity_ids = [var.workload_identities[local.collector.identity].id]
  }

  registry {
    server   = var.registry_login_server
    identity = var.workload_identities[local.collector.identity].id
  }

  dynamic "secret" {
    for_each = local.collector.secrets
    content {
      name                = secret.value.keyVaultSecret
      identity            = var.workload_identities[local.collector.identity].id
      key_vault_secret_id = "${var.vault_uri}secrets/${secret.value.keyVaultSecret}"
    }
  }

  template {
    min_replicas = 1
    max_replicas = 1

    container {
      name   = "otel-collector"
      image  = var.otel_collector_image
      cpu    = 0.5
      memory = "1Gi"

      dynamic "env" {
        for_each = local.collector.env
        content {
          name  = env.value.name
          value = env.value.value
        }
      }

      dynamic "env" {
        for_each = local.collector.secrets
        content {
          name        = env.value.name
          secret_name = env.value.keyVaultSecret
        }
      }
    }
  }

  ingress {
    external_enabled = true
    target_port      = 4318
    traffic_weight {
      percentage      = 100
      latest_revision = true
    }
    ip_security_restriction {
      name             = "container-apps"
      action           = "Allow"
      ip_address_range = "10.20.0.0/23"
    }
    ip_security_restriction {
      name             = "cloud-shell"
      action           = "Allow"
      ip_address_range = "10.20.4.0/24"
    }
  }

  lifecycle {
    ignore_changes = [template[0].container[0].image]
  }
}
