# The environment and the API app of the TAYZU_EDGE_006 self-test root, in a
# module as in infra/modules/containers, so that the origins' host names
# cross a module output. The API app is created only once the secrets are
# set (workload_secrets_ready, design D5, N10). Never applied.

resource "azurerm_container_app_environment" "this" {
  name                = "tayzu-environment"
  location            = "northeurope"
  resource_group_name = "rg"
}

resource "azurerm_container_app" "api" {
  count = 0

  name                         = "tayzu-api"
  container_app_environment_id = azurerm_container_app_environment.this.id
  resource_group_name          = "rg"
  revision_mode                = "Single"

  template {
    container {
      name   = "api"
      image  = "mcr.microsoft.com/k8se/quickstart:latest"
      cpu    = 0.5
      memory = "1Gi"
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

# The API app's ingress FQDN, from its fixed name and the environment's
# default domain.
output "api_host_name" {
  value = "tayzu-api.${azurerm_container_app_environment.this.default_domain}"
}

# The API app's ingress FQDN, read from the app.
output "api_fqdn" {
  value = one(azurerm_container_app.api[*].ingress[0].fqdn)
}

# One revision's FQDN, not the app's.
output "api_latest_revision_fqdn" {
  value = one(azurerm_container_app.api[*].latest_revision_fqdn)
}

# Another app's FQDN.
output "collector_host_name" {
  value = "tayzu-otel-collector.${azurerm_container_app_environment.this.default_domain}"
}
