# The self-test root of policy TAYZU_APP_004 (046 task 6.5, design D1, D6):
# every job's trigger is chosen per job from its manifest entry, a manual
# trigger or a schedule trigger, never an event trigger, and the schedule's
# cron comes from the manifest, never a literal. Read by
# apps/api/src/infra-containers.test.ts only; never applied, never part of
# infra/.

variable "purge_job_enabled" {
  type    = bool
  default = false
}

module "containers" {
  source = "./modules/containers"
}

locals {
  jobs = jsondecode(file("${path.module}/workloads.json")).jobs

  job_values = {
    for name, job in local.jobs : name => { purge_job_enabled = var.purge_job_enabled }
  }

  # A job runs on its schedule when it has one and its switch, if any, is on.
  scheduled = {
    for name, job in local.jobs : name => (
      try(job.schedule, null) != null &&
      try(templatestring(job.schedule.enabled, local.job_values[name]), "true") == "true"
    )
  }
}

# Both triggers dynamic, chosen per job from its manifest entry: passes.
resource "azurerm_container_app_job" "from_manifest" {
  for_each = local.jobs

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
}

# Every job started manually, whatever its manifest entry says (the state
# before task 6.5): fails.
resource "azurerm_container_app_job" "manual_only" {
  for_each = local.jobs

  name                         = each.key
  location                     = "northeurope"
  resource_group_name          = "rg"
  container_app_environment_id = "env"
  replica_timeout_in_seconds   = 1800

  manual_trigger_config {
    parallelism              = 1
    replica_completion_count = 1
  }

  template {
    container {
      name   = "job"
      image  = "image"
      cpu    = 0.5
      memory = "1Gi"
    }
  }
}

# One literal schedule for every job: fails.
resource "azurerm_container_app_job" "literal_schedule" {
  for_each = local.jobs

  name                         = each.key
  location                     = "northeurope"
  resource_group_name          = "rg"
  container_app_environment_id = "env"
  replica_timeout_in_seconds   = 1800

  schedule_trigger_config {
    cron_expression          = "0 3 * * *"
    parallelism              = 1
    replica_completion_count = 1
  }

  template {
    container {
      name   = "job"
      image  = "image"
      cpu    = 0.5
      memory = "1Gi"
    }
  }
}

# A dynamic schedule beside a static manual trigger, so a scheduled job
# would carry both: fails.
resource "azurerm_container_app_job" "static_manual" {
  for_each = local.jobs

  name                         = each.key
  location                     = "northeurope"
  resource_group_name          = "rg"
  container_app_environment_id = "env"
  replica_timeout_in_seconds   = 1800

  manual_trigger_config {
    parallelism              = 1
    replica_completion_count = 1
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
}

# A dynamic manual trigger only: a scheduled job would have no trigger at
# all: fails.
resource "azurerm_container_app_job" "manual_dynamic_only" {
  for_each = local.jobs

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

  template {
    container {
      name   = "job"
      image  = "image"
      cpu    = 0.5
      memory = "1Gi"
    }
  }
}

# A dynamic schedule only: a manual job would have no trigger at all: fails.
resource "azurerm_container_app_job" "schedule_dynamic_only" {
  for_each = local.jobs

  name                         = each.key
  location                     = "northeurope"
  resource_group_name          = "rg"
  container_app_environment_id = "env"
  replica_timeout_in_seconds   = 1800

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
}

# Both triggers dynamic, plus an event trigger, which the design names for
# no job: fails.
resource "azurerm_container_app_job" "event_trigger" {
  for_each = local.jobs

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

  dynamic "event_trigger_config" {
    for_each = []
    content {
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
}

# Both triggers dynamic, but the schedule's cron a literal, the same for
# every scheduled job instead of its manifest entry's: fails.
resource "azurerm_container_app_job" "literal_cron" {
  for_each = local.jobs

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
      cron_expression          = "0 3 * * *"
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
}

# No trigger at all: fails.
resource "azurerm_container_app_job" "no_trigger" {
  for_each = local.jobs

  name                         = each.key
  location                     = "northeurope"
  resource_group_name          = "rg"
  container_app_environment_id = "env"
  replica_timeout_in_seconds   = 1800

  template {
    container {
      name   = "job"
      image  = "image"
      cpu    = 0.5
      memory = "1Gi"
    }
  }
}
