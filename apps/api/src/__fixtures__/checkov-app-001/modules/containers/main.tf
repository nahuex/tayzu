# A `containers` module for the TAYZU_APP_001 self-test, as
# infra/modules/containers declares the API app, gated on the secrets like
# the real one. Never applied, never part of infra/.

variable "api_max_replicas" {
  type = number
}

variable "api_image" {
  type    = string
  default = null
}

variable "workload_secrets_ready" {
  type    = bool
  default = false
}

# One replica, the ceiling from the module's variable: passes, and follows
# the sentinel.
resource "azurerm_container_app" "api" {
  count = var.workload_secrets_ready ? 1 : 0

  name                         = "tayzu-api"
  container_app_environment_id = "env"
  resource_group_name          = "rg"
  revision_mode                = "Single"

  template {
    min_replicas = 1
    max_replicas = var.api_max_replicas

    container {
      name   = "api"
      image  = var.api_image
      cpu    = 0.5
      memory = "1Gi"
    }
  }
}
