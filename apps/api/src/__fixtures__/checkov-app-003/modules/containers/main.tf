# A `containers` module for the TAYZU_APP_003 self-test, as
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
  api_env = [{ name = "CERBOS_ADDRESS", value = "127.0.0.1:3593" }]
}

# The application and the sidecar, the ingress on the application's port:
# passes.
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

  lifecycle {
    ignore_changes = [
      template[0].container[0].image,
      template[0].container[1].image,
    ]
  }
}
