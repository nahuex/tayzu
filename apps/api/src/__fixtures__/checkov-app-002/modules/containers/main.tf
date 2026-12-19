# A `containers` module for the TAYZU_APP_002 self-test, as
# infra/modules/containers declares the API app, gated on the secrets and
# with its variables rendered by a dynamic block like the real one. Never
# applied, never part of infra/.

variable "api_image" {
  type    = string
  default = null
}

variable "cerbos_image" {
  type    = string
  default = null
}

variable "workload_secrets_ready" {
  type    = bool
  default = false
}

locals {
  api_env = [{ name = "NODE_ENV", value = "production" }]
}

# Both probes on the application container: passes.
resource "azurerm_container_app" "api" {
  count = var.workload_secrets_ready ? 1 : 0

  name                         = "tayzu-api"
  container_app_environment_id = "env"
  resource_group_name          = "rg"
  revision_mode                = "Single"

  template {
    min_replicas = 1
    max_replicas = 3

    container {
      name   = "api"
      image  = var.api_image
      cpu    = 0.5
      memory = "1Gi"

      dynamic "env" {
        for_each = local.api_env
        content {
          name  = env.value.name
          value = env.value.value
        }
      }

      liveness_probe {
        transport = "HTTP"
        port      = 3000
        path      = "/healthz"
      }

      startup_probe {
        transport = "HTTP"
        port      = 3000
        path      = "/healthz"
      }
    }

    container {
      name   = "cerbos"
      image  = var.cerbos_image
      cpu    = 0.25
      memory = "0.5Gi"
    }
  }

  ingress {
    external_enabled = true
    target_port      = 3000
    traffic_weight {
      percentage      = 100
      latest_revision = true
    }
  }
}
