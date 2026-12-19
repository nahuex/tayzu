# The self-test root of policy TAYZU_APP_001 (046 task 6.4, design D6; Q33):
# the API app runs one replica at least and scales up to its per-environment
# ceiling, read from the root variable api_max_replicas. Read by
# apps/api/src/infra-containers.test.ts only, with fixture.tfvars.json and
# with a sentinel copy of it (fixture policy sentinel-checks/TAYZU_APP_901.yaml);
# never applied, never part of infra/.

variable "api_max_replicas" {
  type = number
}

# Another variable that also holds 3: reading it instead of the ceiling
# passes TAYZU_APP_001 and fails the sentinel run.
variable "other_max_replicas" {
  type = number
}

variable "api_image" {
  type    = string
  default = null
}

# The ceiling passed through a module, as infra/main.tf passes it to
# infra/modules/containers: passes, and follows the sentinel.
module "containers" {
  source           = "./modules/containers"
  api_max_replicas = var.api_max_replicas
}

# One replica, the ceiling from the root variable: passes, and follows the
# sentinel.
resource "azurerm_container_app" "from_variable" {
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

# A literal ceiling: passes TAYZU_APP_001, fails the sentinel run.
resource "azurerm_container_app" "literal_ceiling" {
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
    }
  }
}

# The ceiling from another variable: passes TAYZU_APP_001, fails the
# sentinel run.
resource "azurerm_container_app" "other_variable" {
  name                         = "tayzu-api"
  container_app_environment_id = "env"
  resource_group_name          = "rg"
  revision_mode                = "Single"

  template {
    min_replicas = 1
    max_replicas = var.other_max_replicas

    container {
      name   = "api"
      image  = var.api_image
      cpu    = 0.5
      memory = "1Gi"
    }
  }
}

# Another app (the collector, TAYZU_APP_005) with no replica bounds: not the
# API, passes.
resource "azurerm_container_app" "not_the_api" {
  name                         = "tayzu-otel-collector"
  container_app_environment_id = "env"
  resource_group_name          = "rg"
  revision_mode                = "Single"

  template {
    container {
      name   = "otel-collector"
      image  = "collector"
      cpu    = 0.5
      memory = "1Gi"
    }
  }
}

# Scales to zero: fails.
resource "azurerm_container_app" "min_zero" {
  name                         = "tayzu-api"
  container_app_environment_id = "env"
  resource_group_name          = "rg"
  revision_mode                = "Single"

  template {
    min_replicas = 0
    max_replicas = var.api_max_replicas

    container {
      name   = "api"
      image  = var.api_image
      cpu    = 0.5
      memory = "1Gi"
    }
  }
}

# The minimum left to the provider (Azure then scales to zero): fails.
resource "azurerm_container_app" "min_unset" {
  name                         = "tayzu-api"
  container_app_environment_id = "env"
  resource_group_name          = "rg"
  revision_mode                = "Single"

  template {
    max_replicas = var.api_max_replicas

    container {
      name   = "api"
      image  = var.api_image
      cpu    = 0.5
      memory = "1Gi"
    }
  }
}

# Two replicas at least, not the one of D6: fails.
resource "azurerm_container_app" "min_two" {
  name                         = "tayzu-api"
  container_app_environment_id = "env"
  resource_group_name          = "rg"
  revision_mode                = "Single"

  template {
    min_replicas = 2
    max_replicas = var.api_max_replicas

    container {
      name   = "api"
      image  = var.api_image
      cpu    = 0.5
      memory = "1Gi"
    }
  }
}

# The ceiling left to Azure's default of 10: fails.
resource "azurerm_container_app" "max_unset" {
  name                         = "tayzu-api"
  container_app_environment_id = "env"
  resource_group_name          = "rg"
  revision_mode                = "Single"

  template {
    min_replicas = 1

    container {
      name   = "api"
      image  = var.api_image
      cpu    = 0.5
      memory = "1Gi"
    }
  }
}

# A ceiling of zero: fails.
resource "azurerm_container_app" "max_zero" {
  name                         = "tayzu-api"
  container_app_environment_id = "env"
  resource_group_name          = "rg"
  revision_mode                = "Single"

  template {
    min_replicas = 1
    max_replicas = 0

    container {
      name   = "api"
      image  = var.api_image
      cpu    = 0.5
      memory = "1Gi"
    }
  }
}
