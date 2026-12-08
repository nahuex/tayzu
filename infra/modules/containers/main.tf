# The `containers` module of design D1 (046): the internal Container Apps
# environment (design D3, D6; Q25, N8, N12) and its apps. The apps' containers,
# variables, secrets, identities, probes and replica bounds are completed by
# group 6 (tasks 6.3, 6.4 and 6.6); this module holds the network shape that
# task 4.4 checks.

# Internal, in the VNET, with no public endpoint: Front Door reaches it only
# through Private Link (design D3, Q25; policy TAYZU_NET_003). Its logs and
# their diagnostic setting are task 8.2's (design D10).
resource "azurerm_container_app_environment" "this" {
  name                           = "tayzu-environment"
  location                       = var.location
  resource_group_name            = var.resource_group_name
  infrastructure_subnet_id       = var.infrastructure_subnet_id
  internal_load_balancer_enabled = true
  public_network_access          = "Disabled"

  workload_profile {
    name                  = "Consumption"
    workload_profile_type = "Consumption"
  }
}

# Peer-to-peer encryption between the apps (design D6, N12). azurerm 5.14.0
# has no attribute for properties.peerTrafficConfiguration.encryption, so
# azapi sets it on the environment (Q71; policy TAYZU_NET_008), at the API
# version azurerm 5.14.0 uses for the environment.
resource "azapi_update_resource" "peer_traffic_encryption" {
  type        = "Microsoft.App/managedEnvironments@2025-07-01"
  resource_id = azurerm_container_app_environment.this.id

  body = {
    properties = {
      peerTrafficConfiguration = {
        encryption = {
          enabled = true
        }
      }
    }
  }
}

# The API. Its ingress, external inside the internal environment, accepts
# traffic from the VNET only, which is Front Door's Private Link path (design
# D3, N8; policy TAYZU_NET_004). Created once the secrets are set (design D5,
# N10). Task 6.3 completes its configuration and task 6.4 its containers,
# probes and replica bounds.
resource "azurerm_container_app" "api" {
  count = var.workload_secrets_ready ? 1 : 0

  name                         = "tayzu-api"
  container_app_environment_id = azurerm_container_app_environment.this.id
  resource_group_name          = var.resource_group_name
  revision_mode                = "Single"
  workload_profile_name        = "Consumption"

  template {
    container {
      name   = "api"
      image  = var.api_image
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

  lifecycle {
    precondition {
      condition     = var.api_image != null
      error_message = "The API app needs an image (task 6.4)."
    }
  }
}

# The telemetry collector, one replica (design D6, D8). Its ingress is
# external inside the internal environment so that the operator path reaches
# it, and admits only the Container Apps infrastructure subnet and Cloud
# Shell's container subnet (Q67; policy TAYZU_NET_004). The image is the
# contrib collector pinned in scripts/ci/Dockerfile.images (stage
# otel-collector). Task 6.6 completes its configuration and identity.
resource "azurerm_container_app" "otel_collector" {
  count = var.workload_secrets_ready ? 1 : 0

  name                         = "tayzu-otel-collector"
  container_app_environment_id = azurerm_container_app_environment.this.id
  resource_group_name          = var.resource_group_name
  revision_mode                = "Single"
  workload_profile_name        = "Consumption"

  template {
    min_replicas = 1
    max_replicas = 1

    container {
      name   = "otel-collector"
      image  = "otel/opentelemetry-collector-contrib:0.165.0@sha256:e40d61f10c9a617cca1ffd1be4d7e2b3a4b0f0001798ff07e58cabe82e618cea"
      cpu    = 0.5
      memory = "1Gi"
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
}
