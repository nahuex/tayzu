# A `containers` module for the TAYZU_APP_004 self-test, as
# infra/modules/containers declares the jobs: one job per manifest entry,
# gated on the secrets, each job's trigger chosen from its entry. Never
# applied, never part of infra/.

variable "workload_secrets_ready" {
  type    = bool
  default = false
}

variable "purge_job_enabled" {
  type    = bool
  default = false
}

locals {
  jobs = jsondecode(file("${path.module}/../../workloads.json")).jobs

  job_values = {
    for name, job in local.jobs : name => { purge_job_enabled = var.purge_job_enabled }
  }

  scheduled = {
    for name, job in local.jobs : name => (
      try(job.schedule, null) != null &&
      try(templatestring(job.schedule.enabled, local.job_values[name]), "true") == "true"
    )
  }
}

# Both triggers dynamic, chosen per job: passes.
resource "azurerm_container_app_job" "this" {
  for_each = var.workload_secrets_ready ? local.jobs : {}

  name                         = each.key
  location                     = "northeurope"
  resource_group_name          = "rg"
  container_app_environment_id = "env"
  replica_timeout_in_seconds   = 1800

  dynamic "manual_trigger_config" {
    for_each = local.scheduled[each.key] ? [] : [1]
    content {
      parallelism              = 1
      replica_completion_count = 1
    }
  }

  dynamic "schedule_trigger_config" {
    for_each = local.scheduled[each.key] ? [each.value.schedule] : []
    content {
      cron_expression          = schedule_trigger_config.value.cron
      parallelism              = 1
      replica_completion_count = 1
    }
  }

  template {
    container {
      name   = "job"
      image  = "image"
      cpu    = 0.5
      memory = "1Gi"
    }
  }

  lifecycle {
    ignore_changes = [template[0].container[0].image]
  }
}
