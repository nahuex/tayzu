# The self-test root of policy TAYZU_APP_002 (046 task 6.4, design D6): the
# API app's application container has a liveness probe and a startup probe
# on GET /healthz, on the port its ingress targets. Read by
# apps/api/src/infra-containers.test.ts only; never applied, never part of
# infra/.

variable "api_image" {
  type    = string
  default = null
}

variable "cerbos_image" {
  type    = string
  default = null
}

module "containers" {
  source = "./modules/containers"
}

# Both probes on the application container, the sidecar beside it: passes.
resource "azurerm_container_app" "compliant" {
  name                         = "tayzu-api"
  container_app_environment_id = "env"
  resource_group_name          = "rg"
  revision_mode                = "Single"

  template {
    container {
      name   = "api"
      image  = var.api_image
      cpu    = 0.5
      memory = "1Gi"

      liveness_probe {
        transport = "HTTP"
        port      = 3000
        path      = "/healthz"
      }

      startup_probe {
        transport               = "HTTP"
        port                    = 3000
        path                    = "/healthz"
        failure_count_threshold = 10
      }
    }

    container {
      name   = "cerbos"
      image  = var.cerbos_image
      cpu    = 0.25
      memory = "0.5Gi"
    }
  }
}

# Both probes, the application container alone (rendered as one block, not
# a list): passes TAYZU_APP_002, which does not count containers.
resource "azurerm_container_app" "one_container" {
  name                         = "tayzu-api"
  container_app_environment_id = "env"
  resource_group_name          = "rg"
  revision_mode                = "Single"

  template {
    container {
      name   = "api"
      image  = var.api_image
      cpu    = 0.5
      memory = "1Gi"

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
  }
}

# Another app (the collector) with no probe: not the API, passes.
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

# No probe at all: fails.
resource "azurerm_container_app" "no_probes" {
  name                         = "tayzu-api"
  container_app_environment_id = "env"
  resource_group_name          = "rg"
  revision_mode                = "Single"

  template {
    container {
      name   = "api"
      image  = var.api_image
      cpu    = 0.5
      memory = "1Gi"
    }

    container {
      name   = "cerbos"
      image  = var.cerbos_image
      cpu    = 0.25
      memory = "0.5Gi"
    }
  }
}

# A startup probe and no liveness probe: fails.
resource "azurerm_container_app" "no_liveness" {
  name                         = "tayzu-api"
  container_app_environment_id = "env"
  resource_group_name          = "rg"
  revision_mode                = "Single"

  template {
    container {
      name   = "api"
      image  = var.api_image
      cpu    = 0.5
      memory = "1Gi"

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
}

# A liveness probe and no startup probe: fails.
resource "azurerm_container_app" "no_startup" {
  name                         = "tayzu-api"
  container_app_environment_id = "env"
  resource_group_name          = "rg"
  revision_mode                = "Single"

  template {
    container {
      name   = "api"
      image  = var.api_image
      cpu    = 0.5
      memory = "1Gi"

      liveness_probe {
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
}

# A readiness probe on /healthz instead of the liveness and startup probes:
# fails.
resource "azurerm_container_app" "readiness_only" {
  name                         = "tayzu-api"
  container_app_environment_id = "env"
  resource_group_name          = "rg"
  revision_mode                = "Single"

  template {
    container {
      name   = "api"
      image  = var.api_image
      cpu    = 0.5
      memory = "1Gi"

      readiness_probe {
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
}

# The liveness probe on another path: fails.
resource "azurerm_container_app" "liveness_other_path" {
  name                         = "tayzu-api"
  container_app_environment_id = "env"
  resource_group_name          = "rg"
  revision_mode                = "Single"

  template {
    container {
      name   = "api"
      image  = var.api_image
      cpu    = 0.5
      memory = "1Gi"

      liveness_probe {
        transport = "HTTP"
        port      = 3000
        path      = "/"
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
}

# The startup probe on another path: fails.
resource "azurerm_container_app" "startup_other_path" {
  name                         = "tayzu-api"
  container_app_environment_id = "env"
  resource_group_name          = "rg"
  revision_mode                = "Single"

  template {
    container {
      name   = "api"
      image  = var.api_image
      cpu    = 0.5
      memory = "1Gi"

      liveness_probe {
        transport = "HTTP"
        port      = 3000
        path      = "/healthz"
      }

      startup_probe {
        transport = "HTTP"
        port      = 3000
        path      = "/v1/me"
      }
    }

    container {
      name   = "cerbos"
      image  = var.cerbos_image
      cpu    = 0.25
      memory = "0.5Gi"
    }
  }
}

# A TCP liveness probe, which never requests /healthz: fails.
resource "azurerm_container_app" "liveness_tcp" {
  name                         = "tayzu-api"
  container_app_environment_id = "env"
  resource_group_name          = "rg"
  revision_mode                = "Single"

  template {
    container {
      name   = "api"
      image  = var.api_image
      cpu    = 0.5
      memory = "1Gi"

      liveness_probe {
        transport = "TCP"
        port      = 3000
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
}

# The startup probe on the sidecar's HTTP port: fails.
resource "azurerm_container_app" "startup_other_port" {
  name                         = "tayzu-api"
  container_app_environment_id = "env"
  resource_group_name          = "rg"
  revision_mode                = "Single"

  template {
    container {
      name   = "api"
      image  = var.api_image
      cpu    = 0.5
      memory = "1Gi"

      liveness_probe {
        transport = "HTTP"
        port      = 3000
        path      = "/healthz"
      }

      startup_probe {
        transport = "HTTP"
        port      = 3592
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
}

# Both probes on the sidecar, none on the application: fails.
resource "azurerm_container_app" "probes_on_sidecar" {
  name                         = "tayzu-api"
  container_app_environment_id = "env"
  resource_group_name          = "rg"
  revision_mode                = "Single"

  template {
    container {
      name   = "api"
      image  = var.api_image
      cpu    = 0.5
      memory = "1Gi"
    }

    container {
      name   = "cerbos"
      image  = var.cerbos_image
      cpu    = 0.25
      memory = "0.5Gi"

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
  }
}
