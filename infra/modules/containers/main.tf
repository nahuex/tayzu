# The `containers` module of design D1 (046): the internal Container Apps
# environment (design D3, D6; Q25, N8, N12), its apps and its jobs. The apps'
# containers, variables, secrets, identities, probes and replica bounds are
# completed by group 6 (tasks 6.3, 6.4 and 6.6); the jobs are built from
# infra/workloads.json (task 6.1). The environment and the apps hold the
# network shape that task 4.4 checks.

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

# The jobs of design D6, one per entry of infra/workloads.json (design D1,
# Q23), so a job receives exactly the variables the manifest declares for it
# (task 6.1, Q86). A plain value may name a ${placeholder} of job_values,
# resolved per job; a secret is a versionless Key Vault reference read with
# the job's own identity (design D4, D5). The per-execution variables of a
# job's startEnv come from its start, never from here.
locals {
  jobs = jsondecode(file("${path.module}/../../workloads.json")).jobs

  # The placeholders this root can resolve; one it cannot yet is left out,
  # and the job that names it fails its precondition (fail closed).
  platform_values = {
    for name, value in {
      environment          = var.environment
      otlp_endpoint        = var.workload_secrets_ready ? "https://${azurerm_container_app.otel_collector[0].ingress[0].fqdn}" : null
      acs_endpoint         = var.acs_endpoint
      email_sender_address = var.email_sender_address
    } : name => value if value != null
  }

  job_values = {
    for name, job in local.jobs : name => merge(local.platform_values, {
      client_id = var.workload_identities[job.identity].client_id
    })
  }
}

# Created once the secrets are set (design D5, N10). Every job is started
# manually here; task 6.5 adds the schedules, the sidecars and the gate's
# role assignments.
resource "azurerm_container_app_job" "this" {
  for_each = { for name, job in local.jobs : name => job if var.workload_secrets_ready }

  name                         = each.key
  location                     = var.location
  resource_group_name          = var.resource_group_name
  container_app_environment_id = azurerm_container_app_environment.this.id
  workload_profile_name        = "Consumption"
  replica_timeout_in_seconds   = 1800

  identity {
    type         = "UserAssigned"
    identity_ids = [var.workload_identities[each.value.identity].id]
  }

  registry {
    server   = var.registry_login_server
    identity = var.workload_identities[each.value.identity].id
  }

  manual_trigger_config {
    parallelism              = 1
    replica_completion_count = 1
  }

  dynamic "secret" {
    for_each = each.value.secrets
    content {
      name                = secret.value.keyVaultSecret
      identity            = var.workload_identities[each.value.identity].id
      key_vault_secret_id = "${var.vault_uri}secrets/${secret.value.keyVaultSecret}"
    }
  }

  template {
    container {
      name   = "job"
      image  = var.job_image
      args   = each.value.command
      cpu    = 0.5
      memory = "1Gi"

      dynamic "env" {
        for_each = each.value.env
        content {
          name  = env.value.name
          value = templatestring(env.value.value, local.job_values[each.key])
        }
      }

      dynamic "env" {
        for_each = each.value.secrets
        content {
          name        = env.value.name
          secret_name = env.value.keyVaultSecret
        }
      }
    }
  }

  lifecycle {
    # The pipeline owns the images, always by digest (design D6, D9; Q28).
    ignore_changes = [template[0].container[0].image]

    precondition {
      condition     = var.job_image != null
      error_message = "The jobs need an image (design D7)."
    }

    precondition {
      condition = alltrue([
        for entry in each.value.env : can(templatestring(entry.value, local.job_values[each.key]))
      ])
      error_message = "A plain value of this job in infra/workloads.json names a placeholder this root does not provide yet."
    }
  }
}
