# The `containers` module of design D1 (046): the internal Container Apps
# environment (design D3, D6; Q25, N8, N12), its apps and its jobs. Every
# workload's identity, variables and Key Vault references come from
# infra/workloads.json (tasks 6.1 and 6.2); the apps' configuration,
# containers, probes and replica bounds are completed by tasks 6.3, 6.4 and
# 6.6. The environment and the apps hold the network shape that task 4.4
# checks.

# Internal, in the VNET, with no public endpoint: Front Door reaches it only
# through Private Link (design D3, Q25; policy TAYZU_NET_003). Its logs go to
# azure-monitor, that is through the diagnostic setting below, with no
# workspace of its own: log-analytics would wire the workspace through its
# shared key (design D10, Q41; policy TAYZU_MON_003).
resource "azurerm_container_app_environment" "this" {
  name                           = "tayzu-environment"
  location                       = var.location
  resource_group_name            = var.resource_group_name
  infrastructure_subnet_id       = var.infrastructure_subnet_id
  internal_load_balancer_enabled = true
  public_network_access          = "Disabled"
  logs_destination               = "azure-monitor"

  workload_profile {
    name                  = "Consumption"
    workload_profile_type = "Consumption"
  }
}

# The environment's console logs (every container's stdout, the Cerbos
# decision log included) and system logs to the environment's workspace, in
# their resource-specific tables, kept at 365/730 days (design D10; Q45, Q56;
# policy TAYZU_MON_003). Each category is named, never a category group.
resource "azurerm_monitor_diagnostic_setting" "environment" {
  name                           = "tayzu-logs"
  target_resource_id             = azurerm_container_app_environment.this.id
  log_analytics_workspace_id     = var.log_analytics_workspace_id
  log_analytics_destination_type = "Dedicated"

  enabled_log {
    category = "ContainerAppConsoleLogs"
  }
  enabled_log {
    category = "ContainerAppSystemLogs"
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
# N10). Its variables and Key Vault references are the manifest's
# tayzu-api entry, read with its own identity (design D4, D5; task 6.2).
# Its configuration (task 6.3) names a placeholder per root input; a
# placeholder left unresolved (an input left null) fails the precondition
# below once workload_secrets_ready is on, as for the purge-warning job. One
# replica at least, up to
# the environment's ceiling (design D6, Q33; policy TAYZU_APP_001); probes on
# the health route (TAYZU_APP_002); the application and the Cerbos sidecar,
# reached on loopback only (design D7, Q50; TAYZU_APP_003).
resource "azurerm_container_app" "api" {
  count = var.workload_secrets_ready ? 1 : 0

  name                         = "tayzu-api"
  container_app_environment_id = azurerm_container_app_environment.this.id
  resource_group_name          = var.resource_group_name
  revision_mode                = "Single"
  workload_profile_name        = "Consumption"

  identity {
    type         = "UserAssigned"
    identity_ids = [var.workload_identities[local.api.identity].id]
  }

  # Pulls with its own identity's AcrPull, never an admin user (design D5, Q39).
  registry {
    server   = var.registry_login_server
    identity = var.workload_identities[local.api.identity].id
  }

  dynamic "secret" {
    for_each = local.api.secrets
    content {
      name                = secret.value.keyVaultSecret
      identity            = var.workload_identities[local.api.identity].id
      key_vault_secret_id = "${var.vault_uri}secrets/${secret.value.keyVaultSecret}"
    }
  }

  template {
    min_replicas = 1
    max_replicas = var.api_max_replicas

    container {
      name   = "api"
      image  = var.api_image
      cpu    = 0.5
      memory = "1Gi"

      dynamic "env" {
        for_each = local.api.env
        content {
          name  = env.value.name
          value = templatestring(env.value.value, local.api_values)
        }
      }

      dynamic "env" {
        for_each = local.api.secrets
        content {
          name        = env.value.name
          secret_name = env.value.keyVaultSecret
        }
      }

      # GET /healthz of apps/api/src/server.ts, on the port the ingress
      # targets and the manifest's PORT sets. The startup probe gives the
      # process about 50 seconds to listen; after that, a replica that stops
      # answering for 30 seconds is restarted.
      startup_probe {
        transport               = "HTTP"
        port                    = 3000
        path                    = "/healthz"
        interval_seconds        = 5
        timeout                 = 3
        failure_count_threshold = 10
      }

      liveness_probe {
        transport               = "HTTP"
        port                    = 3000
        path                    = "/healthz"
        interval_seconds        = 10
        timeout                 = 3
        failure_count_threshold = 3
      }
    }

    # The Cerbos sidecar (design D7): no command or args, so it runs the
    # image's `server --config=/config/cerbos.production.yaml`, which binds
    # 127.0.0.1:3592 and 127.0.0.1:3593 only (Q50); CERBOS_ADDRESS points at
    # the gRPC listener.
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
    # The pipeline owns the images, always by digest (design D6, D9; Q28).
    ignore_changes = [
      template[0].container[0].image,
      template[0].container[1].image,
    ]

    precondition {
      condition     = var.api_image != null && var.cerbos_image != null
      error_message = "The API app needs the application and the Cerbos sidecar images (design D6, D7)."
    }

    precondition {
      condition = alltrue([
        for entry in local.api.env : can(templatestring(entry.value, local.api_values))
      ])
      error_message = "A plain value of tayzu-api in infra/workloads.json names a placeholder this root does not provide yet."
    }

    # The sandbox sends only to allowlisted recipient domains (`050` D8, Q15).
    precondition {
      condition     = var.environment != "sandbox" || length(var.email_recipient_domain_allowlist) > 0
      error_message = "The sandbox's email_recipient_domain_allowlist is empty: the sandbox sends only to allowlisted recipient domains (050 design D8)."
    }
  }
}

# The telemetry collector, one replica (design D6, D8). Its ingress is
# external inside the internal environment so that the operator path reaches
# it, and admits only the Container Apps infrastructure subnet and Cloud
# Shell's container subnet (Q67; policies TAYZU_NET_004 and TAYZU_APP_005).
# The image is built from config/otel-collector/Dockerfile: the contrib
# collector pinned in scripts/ci/Dockerfile.images (stage otel-collector) with
# config/otel-collector/config.yaml, which its own command loads, so the
# container sets no command or args. Its variables and Key Vault references
# are the manifest's tayzu-otel-collector entry: the ingestion connection
# string is a Key Vault reference read with the collector's own identity, with
# no container-secret exception (design D4, D8; Q26; task 6.2).
resource "azurerm_container_app" "otel_collector" {
  count = var.workload_secrets_ready ? 1 : 0

  name                         = "tayzu-otel-collector"
  container_app_environment_id = azurerm_container_app_environment.this.id
  resource_group_name          = var.resource_group_name
  revision_mode                = "Single"
  workload_profile_name        = "Consumption"

  identity {
    type         = "UserAssigned"
    identity_ids = [var.workload_identities[local.collector.identity].id]
  }

  # Pulls with its own identity's AcrPull, never an admin user (design D5, Q39).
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

    # The exporter queue's persistent storage, the file_storage directory of
    # config/otel-collector/config.yaml (design D8; Q44, Q56). EmptyDir lives
    # as long as the replica: the queue survives a collector restart and a
    # short ingestion outage, not the replacement of the replica.
    volume {
      name         = "file-storage"
      storage_type = "EmptyDir"
    }

    container {
      name   = "otel-collector"
      image  = var.otel_collector_image
      cpu    = 0.5
      memory = "1Gi"

      volume_mounts {
        name = "file-storage"
        path = "/var/lib/otelcol/file_storage"
      }

      dynamic "env" {
        for_each = local.collector.env
        content {
          name  = env.value.name
          value = templatestring(env.value.value, local.collector_values)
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
    # The pipeline owns the images, always by digest (design D6, D9; Q28).
    ignore_changes = [template[0].container[0].image]

    precondition {
      condition     = var.otel_collector_image != null
      error_message = "The collector app needs the collector image (config/otel-collector/Dockerfile; design D6, D8)."
    }

    precondition {
      condition = alltrue([
        for entry in local.collector.env : can(templatestring(entry.value, local.collector_values))
      ])
      error_message = "A plain value of tayzu-otel-collector in infra/workloads.json names a placeholder this root does not provide yet."
    }
  }
}

# The integrations worker (`004` design D1, D7, D11): another entry point of the
# API's image, with no ingress, so nothing reaches it. It exists only in an
# environment with the GitHub App. Its variables and Key Vault references are
# the manifest's tayzu-integrations-worker entry: its two database addresses
# and the App's id and private key, nothing of sessions, email or migrations.
# One replica: nothing from outside would start it, and one is enough for now.
resource "azurerm_container_app" "integrations_worker" {
  count = var.workload_secrets_ready ? local.integrations_worker_count : 0

  name                         = "tayzu-integrations-worker"
  container_app_environment_id = azurerm_container_app_environment.this.id
  resource_group_name          = var.resource_group_name
  revision_mode                = "Single"
  workload_profile_name        = "Consumption"

  identity {
    type         = "UserAssigned"
    identity_ids = [var.workload_identities[local.integrations_worker.identity].id]
  }

  # Pulls with its own identity's AcrPull, never an admin user (design D5, Q39).
  registry {
    server   = var.registry_login_server
    identity = var.workload_identities[local.integrations_worker.identity].id
  }

  dynamic "secret" {
    for_each = local.integrations_worker.secrets
    content {
      name                = secret.value.keyVaultSecret
      identity            = var.workload_identities[local.integrations_worker.identity].id
      key_vault_secret_id = "${var.vault_uri}secrets/${secret.value.keyVaultSecret}"
    }
  }

  template {
    min_replicas = 1
    max_replicas = 1

    # The worker gives its work back in 25 seconds (integrations-worker.ts).
    termination_grace_period_seconds = 30

    container {
      name   = "integrations-worker"
      image  = var.api_image
      args   = local.integrations_worker.command
      cpu    = 0.5
      memory = "1Gi"

      dynamic "env" {
        for_each = local.integrations_worker.env
        content {
          name  = env.value.name
          value = templatestring(env.value.value, local.integrations_worker_values)
        }
      }

      dynamic "env" {
        for_each = local.integrations_worker.secrets
        content {
          name        = env.value.name
          secret_name = env.value.keyVaultSecret
        }
      }

      # GET /healthz on the manifest's PORT, with the API's times.
      startup_probe {
        transport               = "HTTP"
        port                    = 3000
        path                    = "/healthz"
        interval_seconds        = 5
        timeout                 = 3
        failure_count_threshold = 10
      }

      liveness_probe {
        transport               = "HTTP"
        port                    = 3000
        path                    = "/healthz"
        interval_seconds        = 10
        timeout                 = 3
        failure_count_threshold = 3
      }
    }

    # The Cerbos sidecar, as the API's (design D7), on loopback only (Q50).
    container {
      name   = "cerbos"
      image  = var.cerbos_image
      cpu    = 0.25
      memory = "0.5Gi"
    }
  }

  lifecycle {
    # The pipeline owns the images, always by digest (design D6, D9; Q28).
    ignore_changes = [
      template[0].container[0].image,
      template[0].container[1].image,
    ]

    precondition {
      condition     = var.api_image != null && var.cerbos_image != null
      error_message = "The integrations worker needs the application and the Cerbos sidecar images (004 design D1)."
    }

    precondition {
      condition = alltrue([
        for entry in local.integrations_worker.env : can(templatestring(entry.value, local.integrations_worker_values))
      ])
      error_message = "A plain value of tayzu-integrations-worker in infra/workloads.json names a placeholder this root does not provide yet."
    }
  }
}

# The workflows worker (`006` design D1, D4, D11): as the integrations worker,
# another entry point of the API's image with no ingress, and in every
# environment. It sends requests to addresses that tenants write, so it is a
# process of its own: it has the private key of the organizations' secrets and
# nothing of the GitHub App. A webhook of a tenant reaches only public
# addresses, which the worker checks before each request (`006` D9).
resource "azurerm_container_app" "workflows_worker" {
  count = var.workload_secrets_ready ? 1 : 0

  name                         = "tayzu-workflows-worker"
  container_app_environment_id = azurerm_container_app_environment.this.id
  resource_group_name          = var.resource_group_name
  revision_mode                = "Single"
  workload_profile_name        = "Consumption"

  identity {
    type         = "UserAssigned"
    identity_ids = [var.workload_identities[local.workflows_worker.identity].id]
  }

  # Pulls with its own identity's AcrPull, never an admin user (design D5, Q39).
  registry {
    server   = var.registry_login_server
    identity = var.workload_identities[local.workflows_worker.identity].id
  }

  dynamic "secret" {
    for_each = local.workflows_worker.secrets
    content {
      name                = secret.value.keyVaultSecret
      identity            = var.workload_identities[local.workflows_worker.identity].id
      key_vault_secret_id = "${var.vault_uri}secrets/${secret.value.keyVaultSecret}"
    }
  }

  template {
    min_replicas = 1
    max_replicas = 1

    # The worker gives its work back in 25 seconds (workflows-worker.ts).
    termination_grace_period_seconds = 30

    container {
      name   = "workflows-worker"
      image  = var.api_image
      args   = local.workflows_worker.command
      cpu    = 0.5
      memory = "1Gi"

      dynamic "env" {
        for_each = local.workflows_worker.env
        content {
          name  = env.value.name
          value = templatestring(env.value.value, local.workflows_worker_values)
        }
      }

      dynamic "env" {
        for_each = local.workflows_worker.secrets
        content {
          name        = env.value.name
          secret_name = env.value.keyVaultSecret
        }
      }

      # GET /healthz on the manifest's PORT, with the API's times.
      startup_probe {
        transport               = "HTTP"
        port                    = 3000
        path                    = "/healthz"
        interval_seconds        = 5
        timeout                 = 3
        failure_count_threshold = 10
      }

      liveness_probe {
        transport               = "HTTP"
        port                    = 3000
        path                    = "/healthz"
        interval_seconds        = 10
        timeout                 = 3
        failure_count_threshold = 3
      }
    }

    # The Cerbos sidecar, as the API's (design D7), on loopback only (Q50).
    container {
      name   = "cerbos"
      image  = var.cerbos_image
      cpu    = 0.25
      memory = "0.5Gi"
    }
  }

  lifecycle {
    # The pipeline owns the images, always by digest (design D6, D9; Q28).
    ignore_changes = [
      template[0].container[0].image,
      template[0].container[1].image,
    ]

    precondition {
      condition     = var.api_image != null && var.cerbos_image != null
      error_message = "The workflows worker needs the application and the Cerbos sidecar images (006 design D1)."
    }

    precondition {
      condition = alltrue([
        for entry in local.workflows_worker.env : can(templatestring(entry.value, local.workflows_worker_values))
      ])
      error_message = "A plain value of tayzu-workflows-worker in infra/workloads.json names a placeholder this root does not provide yet."
    }
  }
}

# The workloads of design D6, the apps and one job per entry of
# infra/workloads.json (design D1, Q23), so a workload receives exactly the
# variables the manifest declares for it (tasks 6.1 and 6.2, Q86). A plain
# value may name a ${placeholder}, resolved per workload; a secret is a
# versionless Key Vault reference read with the workload's own identity
# (design D4, D5). The per-execution variables of a job's startEnv come from
# its start, never from here.
locals {
  # Apart from `count`: the pinned Checkov replaces one variable at a time, in no fixed
  # order, and reads `a && b` as true while `a` is still a name.
  integrations_worker_count = var.github_app_enabled ? 1 : 0

  workloads = jsondecode(file("${path.module}/../../workloads.json"))
  jobs      = local.workloads.jobs
  collector = local.workloads.apps["tayzu-otel-collector"]

  # The manifest lists what the API receives with the GitHub App. Without it
  # the API receives none of the App's variables, so GitHub is "not available"
  # (`004` design D2), and no reference names a secret that may not exist.
  api = merge(local.workloads.apps["tayzu-api"], {
    env = [
      for entry in local.workloads.apps["tayzu-api"].env : entry
      if var.github_app_enabled || !startswith(entry.name, "GITHUB_")
    ]
    secrets = [
      for entry in local.workloads.apps["tayzu-api"].secrets : entry
      if var.github_app_enabled || !startswith(entry.name, "GITHUB_")
    ]
  })

  integrations_worker = local.workloads.apps["tayzu-integrations-worker"]
  workflows_worker    = local.workloads.apps["tayzu-workflows-worker"]

  # The placeholders this root can resolve; one it cannot yet is left out,
  # and the workload that names it fails its precondition (fail closed).
  # The collector's own values leave out otlp_endpoint, its own address.
  # The relay's values (`050` D8) go to the API and the jobs, not the
  # collector; the allowlist is mapped even when empty, so an environment
  # that sets it explicitly empty starts its email workloads.
  base_values = {
    for name, value in {
      environment          = var.environment
      email_sender_address = var.email_sender_address
    } : name => value if value != null
  }

  platform_values = merge(local.base_values, {
    for name, value in {
      otlp_endpoint                    = var.workload_secrets_ready ? "https://${azurerm_container_app.otel_collector[0].ingress[0].fqdn}" : null
      smtp_host                        = var.smtp_host
      smtp_port                        = var.smtp_port
      email_recipient_domain_allowlist = join(",", var.email_recipient_domain_allowlist)
    } : name => value if value != null
  })

  # The API's own values (design D3, D6; Q18, Q25): the one public origin,
  # the infrastructure subnet's range its proxy trust admits, the Visma
  # Connect client, the identity routes' mount switch, the password reset's
  # minimum response time (`049` D3) and the GitHub App's ids (`004` D11).
  api_values = merge(local.platform_values, {
    client_id                      = var.workload_identities[local.api.identity].client_id
    public_host_name               = var.public_host_name
    infrastructure_subnet_cidr     = var.infrastructure_subnet_cidr
    visma_connect_discovery_url    = var.visma_connect_discovery_url
    visma_connect_client_id        = var.visma_connect_client_id
    mount_identity_routes          = var.mount_identity_routes
    password_reset_min_response_ms = var.password_reset_min_response_ms
    github_app_slug                = var.github_app_slug
    github_app_client_id           = var.github_app_client_id
  })

  integrations_worker_values = merge(local.platform_values, {
    client_id     = var.workload_identities[local.integrations_worker.identity].client_id
    github_app_id = var.github_app_id
  })

  # The public origin is where the receiver of a webhook reports (`006` D10).
  workflows_worker_values = merge(local.platform_values, {
    client_id        = var.workload_identities[local.workflows_worker.identity].client_id
    public_host_name = var.public_host_name
  })

  collector_values = merge(local.base_values, {
    client_id = var.workload_identities[local.collector.identity].client_id
  })

  job_values = {
    for name, job in local.jobs : name => merge(local.platform_values, {
      client_id                 = var.workload_identities[job.identity].client_id
      purge_job_enabled         = var.purge_job_enabled
      orphan_check_workspace_id = var.orphan_check_workspace_id
    })
  }

  # The jobs' gate collection, one string per job: the manifest's jobs differ
  # in shape, so `var.workload_secrets_ready ? local.jobs : {}` has no common
  # type and fails at plan time, while a map of names converts to {}.
  job_names = { for name, job in local.jobs : name => name }

  # A job runs on its schedule when its manifest entry has one and the
  # schedule's switch, where it has one, resolves to true; any other job is
  # started manually (design D6; Q87). Fail closed: a switch that does not
  # resolve, or resolves to anything but true, leaves the job manual. A sole
  # placeholder resolves to the variable's own type, hence tostring.
  job_scheduled = {
    for name, job in local.jobs : name => (
      try(job.schedule, null) != null && (
        try(job.schedule.enabled, null) == null ||
        try(tostring(templatestring(job.schedule.enabled, local.job_values[name])), "false") == "true"
      )
    )
  }
}

# Created once the secrets are set (design D5, N10; policy TAYZU_APP_006).
# Each job's trigger and its Cerbos sidecar come from its manifest entry
# (design D1, D6, D19; Q87; policy TAYZU_APP_004): a daily schedule for the
# warning and prune jobs and the orphan-marker check, a manual trigger for the
# others, and the purge job's schedule only once purge_job_enabled is on; the
# sidecar only for the backfill and reconcile jobs.
resource "azurerm_container_app_job" "this" {
  for_each = var.workload_secrets_ready ? local.job_names : {}

  name                         = each.key
  location                     = var.location
  resource_group_name          = var.resource_group_name
  container_app_environment_id = azurerm_container_app_environment.this.id
  workload_profile_name        = "Consumption"
  replica_timeout_in_seconds   = 1800

  identity {
    type         = "UserAssigned"
    identity_ids = [var.workload_identities[local.jobs[each.key].identity].id]
  }

  registry {
    server   = var.registry_login_server
    identity = var.workload_identities[local.jobs[each.key].identity].id
  }

  dynamic "manual_trigger_config" {
    for_each = local.job_scheduled[each.key] ? [] : [1]
    content {
      parallelism              = 1
      replica_completion_count = 1
    }
  }

  dynamic "schedule_trigger_config" {
    for_each = local.job_scheduled[each.key] ? [local.jobs[each.key].schedule] : []
    content {
      cron_expression          = schedule_trigger_config.value.cron
      parallelism              = 1
      replica_completion_count = 1
    }
  }

  dynamic "secret" {
    for_each = local.jobs[each.key].secrets
    content {
      name                = secret.value.keyVaultSecret
      identity            = var.workload_identities[local.jobs[each.key].identity].id
      key_vault_secret_id = "${var.vault_uri}secrets/${secret.value.keyVaultSecret}"
    }
  }

  template {
    container {
      name   = "job"
      image  = var.job_image
      args   = local.jobs[each.key].command
      cpu    = 0.5
      memory = "1Gi"

      dynamic "env" {
        for_each = local.jobs[each.key].env
        content {
          name  = env.value.name
          value = templatestring(env.value.value, local.job_values[each.key])
        }
      }

      dynamic "env" {
        for_each = local.jobs[each.key].secrets
        content {
          name        = env.value.name
          secret_name = env.value.keyVaultSecret
        }
      }
    }

    # The Cerbos sidecar, as the API's (design D7): no command or args, so it
    # binds loopback only (Q50), where the job's CERBOS_ADDRESS points.
    dynamic "container" {
      for_each = local.jobs[each.key].sidecar ? [1] : []
      content {
        name   = "cerbos"
        image  = var.cerbos_image
        cpu    = 0.25
        memory = "0.5Gi"
      }
    }
  }

  lifecycle {
    # The pipeline owns the images, always by digest (design D6, D9; Q28).
    ignore_changes = [
      template[0].container[0].image,
      template[0].container[1].image,
    ]

    precondition {
      condition     = var.job_image != null && (!local.jobs[each.key].sidecar || var.cerbos_image != null)
      error_message = "The jobs need an image, and the jobs with the sidecar the Cerbos sidecar image too (design D7)."
    }

    precondition {
      condition = alltrue([
        for entry in local.jobs[each.key].env : can(templatestring(entry.value, local.job_values[each.key]))
      ])
      error_message = "A plain value of this job in infra/workloads.json names a placeholder this root does not provide yet."
    }
  }
}

# ---- The maintenance identity (design D5, C4 item 4; Q75, Q76; policy
# TAYZU_ID_004) ----

# The maintenance workflow's federated identity may only read and start the
# three maintenance jobs (design D6): exactly the jobs
# .github/workflows/identity-maintenance.yml starts. The role and its
# assignments live in the module that declares the jobs and reference the job
# resources, so Checkov renders each scope and each assignment's job, and
# Terraform creates them after the jobs, and again when a job is replaced.
# They are created once workload_secrets_ready is on, as the jobs are (design
# D5, N10), in the one gate form Checkov renders (policy TAYZU_APP_006).
locals {
  maintenance_jobs = {
    "tayzu-backfill-user-blueprint" = "tayzu-backfill-user-blueprint"
    "tayzu-reconcile-users"         = "tayzu-reconcile-users"
    "tayzu-cancel-org-deletion"     = "tayzu-cancel-org-deletion"
  }
}

# Assignable only at the three jobs, listed one by one: Checkov does not
# render a for expression (TAYZU_ID_004). No data action.
resource "azurerm_role_definition" "maintenance_job_starter" {
  count = var.workload_secrets_ready ? 1 : 0

  # Deterministic (046 Q93): the bootstrap's role-assignment condition names
  # this id before the first apply, and a recreation keeps it. Unique per
  # environment and role.
  role_definition_id = uuidv5("url", "https://tayzu.dev/${var.environment}/role/maintenance-job-starter")

  name        = "Tayzu Maintenance Job Starter"
  description = "Reads and starts the three Tayzu maintenance jobs, nothing else (046 design D5, C4 item 4)."
  scope       = azurerm_container_app_job.this["tayzu-backfill-user-blueprint"].id
  assignable_scopes = [
    azurerm_container_app_job.this["tayzu-backfill-user-blueprint"].id,
    azurerm_container_app_job.this["tayzu-reconcile-users"].id,
    azurerm_container_app_job.this["tayzu-cancel-org-deletion"].id,
  ]

  permissions {
    actions = ["Microsoft.App/jobs/read", "Microsoft.App/jobs/start/action"]
  }
}

# One assignment per maintenance job, to the maintenance principal only; it
# holds no other role (design D5, Q76).
resource "azurerm_role_assignment" "maintenance_job_starter" {
  for_each = var.workload_secrets_ready ? local.maintenance_jobs : {}

  scope              = azurerm_container_app_job.this[each.key].id
  role_definition_id = azurerm_role_definition.maintenance_job_starter[0].role_definition_resource_id
  principal_id       = var.maintenance_identity_principal_id
  principal_type     = "ServicePrincipal"
}

# ---- The release identity (design D5, D9; Q46, Q75, Q76, Q91; policies
# TAYZU_ID_004 and TAYZU_ID_005) ----

# The pipeline's federated release identity pushes images (its one AcrPush,
# the identities module's) and updates the apps and jobs by digest, nothing
# more (design D5, D9; Q46). Its roles and their assignments live here, beside
# the apps and the jobs, for the maintenance role's reasons: Checkov renders
# each scope, and Terraform creates them after the apps and jobs, and again
# when one is replaced. They are created once workload_secrets_ready is on, as
# the apps and jobs are (design D5, N10), in the gate forms Checkov renders
# (policy TAYZU_APP_006).

# Reads and writes the three apps and the eight jobs of infra/workloads.json,
# and the integrations worker where the environment has the GitHub App (`004`
# design D11). Two lists, one by one: Checkov does not render a for expression
# or a concat (TAYZU_ID_005).
# No start, no delete, no data action.
resource "azurerm_role_definition" "release" {
  count = var.workload_secrets_ready ? 1 : 0

  # Deterministic (046 Q93): the bootstrap's role-assignment condition names
  # this id before the first apply, and a recreation keeps it. Unique per
  # environment and role.
  role_definition_id = uuidv5("url", "https://tayzu.dev/${var.environment}/role/release")

  name        = "Tayzu Release"
  description = "Reads and updates the Tayzu container apps and jobs, nothing else (046 design D5, D9; Q46)."
  scope       = azurerm_container_app.api[0].id
  assignable_scopes = var.github_app_enabled ? [
    azurerm_container_app.api[0].id,
    azurerm_container_app.otel_collector[0].id,
    azurerm_container_app.workflows_worker[0].id,
    azurerm_container_app_job.this["tayzu-migrate"].id,
    azurerm_container_app_job.this["tayzu-backfill-user-blueprint"].id,
    azurerm_container_app_job.this["tayzu-reconcile-users"].id,
    azurerm_container_app_job.this["tayzu-cancel-org-deletion"].id,
    azurerm_container_app_job.this["tayzu-purge"].id,
    azurerm_container_app_job.this["tayzu-purge-warning"].id,
    azurerm_container_app_job.this["tayzu-rate-limit-prune"].id,
    azurerm_container_app_job.this["tayzu-orphan-marker-check"].id,
    azurerm_container_app.integrations_worker[0].id,
    ] : [
    azurerm_container_app.api[0].id,
    azurerm_container_app.otel_collector[0].id,
    azurerm_container_app.workflows_worker[0].id,
    azurerm_container_app_job.this["tayzu-migrate"].id,
    azurerm_container_app_job.this["tayzu-backfill-user-blueprint"].id,
    azurerm_container_app_job.this["tayzu-reconcile-users"].id,
    azurerm_container_app_job.this["tayzu-cancel-org-deletion"].id,
    azurerm_container_app_job.this["tayzu-purge"].id,
    azurerm_container_app_job.this["tayzu-purge-warning"].id,
    azurerm_container_app_job.this["tayzu-rate-limit-prune"].id,
    azurerm_container_app_job.this["tayzu-orphan-marker-check"].id,
  ]

  permissions {
    actions = [
      "Microsoft.App/containerApps/read",
      "Microsoft.App/containerApps/write",
      "Microsoft.App/jobs/read",
      "Microsoft.App/jobs/write",
    ]
  }
}

# One assignment per app and per job, to the release principal only (design
# D5; Q75, Q76).
resource "azurerm_role_assignment" "release_api" {
  count = var.workload_secrets_ready ? 1 : 0

  scope              = azurerm_container_app.api[0].id
  role_definition_id = azurerm_role_definition.release[0].role_definition_resource_id
  principal_id       = var.release_identity_principal_id
  principal_type     = "ServicePrincipal"
}

resource "azurerm_role_assignment" "release_otel_collector" {
  count = var.workload_secrets_ready ? 1 : 0

  scope              = azurerm_container_app.otel_collector[0].id
  role_definition_id = azurerm_role_definition.release[0].role_definition_resource_id
  principal_id       = var.release_identity_principal_id
  principal_type     = "ServicePrincipal"
}

resource "azurerm_role_assignment" "release_workflows_worker" {
  count = var.workload_secrets_ready ? 1 : 0

  scope              = azurerm_container_app.workflows_worker[0].id
  role_definition_id = azurerm_role_definition.release[0].role_definition_resource_id
  principal_id       = var.release_identity_principal_id
  principal_type     = "ServicePrincipal"
}

# Only where the environment has the worker (`004` design D11).
resource "azurerm_role_assignment" "release_integrations_worker" {
  count = var.workload_secrets_ready ? local.integrations_worker_count : 0

  scope              = azurerm_container_app.integrations_worker[0].id
  role_definition_id = azurerm_role_definition.release[0].role_definition_resource_id
  principal_id       = var.release_identity_principal_id
  principal_type     = "ServicePrincipal"
}

resource "azurerm_role_assignment" "release_jobs" {
  for_each = var.workload_secrets_ready ? local.job_names : {}

  scope              = azurerm_container_app_job.this[each.key].id
  role_definition_id = azurerm_role_definition.release[0].role_definition_resource_id
  principal_id       = var.release_identity_principal_id
  principal_type     = "ServicePrincipal"
}

# The release starts the migration job and waits for its execution before it
# updates the other jobs and the API (design D9, Q91): job read, start and
# execution read, assignable at tayzu-migrate only. With the maintenance role,
# the only roles that start a job (TAYZU_ID_004). No data action.
resource "azurerm_role_definition" "migration_starter" {
  count = var.workload_secrets_ready ? 1 : 0

  # Deterministic (046 Q93): the bootstrap's role-assignment condition names
  # this id before the first apply, and a recreation keeps it. Unique per
  # environment and role.
  role_definition_id = uuidv5("url", "https://tayzu.dev/${var.environment}/role/migration-starter")

  name              = "Tayzu Migration Starter"
  description       = "Reads and starts the Tayzu migration job and reads its executions, nothing else (046 design D9, Q91)."
  scope             = azurerm_container_app_job.this["tayzu-migrate"].id
  assignable_scopes = [azurerm_container_app_job.this["tayzu-migrate"].id]

  permissions {
    actions = [
      "Microsoft.App/jobs/read",
      "Microsoft.App/jobs/start/action",
      "Microsoft.App/jobs/executions/read",
    ]
  }
}

# Its one assignment, at the migration job, to the release principal (Q91).
resource "azurerm_role_assignment" "migration_starter" {
  count = var.workload_secrets_ready ? 1 : 0

  scope              = azurerm_container_app_job.this["tayzu-migrate"].id
  role_definition_id = azurerm_role_definition.migration_starter[0].role_definition_resource_id
  principal_id       = var.release_identity_principal_id
  principal_type     = "ServicePrincipal"
}
