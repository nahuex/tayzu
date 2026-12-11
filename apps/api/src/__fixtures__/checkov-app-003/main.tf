# The self-test root of policy TAYZU_APP_003 (046 task 6.4, design D6, D7;
# Q50): the API app runs exactly two containers, the application (`api`) and
# the Cerbos sidecar (`cerbos`), the sidecar with the image's own loopback
# configuration and no ingress to its ports. Read by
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

# The application and the sidecar, the ingress on the application's port:
# passes.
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
}

# Another app (the collector) with one container: not the API, passes.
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

# The application alone, no sidecar: fails.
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
    }
  }
}

# A third container beside the two: fails.
resource "azurerm_container_app" "three_containers" {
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

    container {
      name   = "extra"
      image  = var.api_image
      cpu    = 0.25
      memory = "0.5Gi"
    }
  }
}

# Two containers, the second not the sidecar: fails.
resource "azurerm_container_app" "sidecar_missing" {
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
      name   = "worker"
      image  = var.api_image
      cpu    = 0.25
      memory = "0.5Gi"
    }
  }
}

# Two containers, the application missing: fails.
resource "azurerm_container_app" "application_missing" {
  name                         = "tayzu-api"
  container_app_environment_id = "env"
  resource_group_name          = "rg"
  revision_mode                = "Single"

  template {
    container {
      name   = "app"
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

# The sidecar's arguments override the image's configuration, binding every
# interface: fails.
resource "azurerm_container_app" "sidecar_args" {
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
      args   = ["server", "--config=/config/cerbos.production.yaml", "--set=server.grpcListenAddr=:3593"]
      cpu    = 0.25
      memory = "0.5Gi"
    }
  }
}

# The sidecar's command replaced: fails.
resource "azurerm_container_app" "sidecar_command" {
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
      name    = "cerbos"
      image   = var.cerbos_image
      command = ["/cerbos", "server", "--config=/config/cerbos.yaml"]
      cpu     = 0.25
      memory  = "0.5Gi"
    }
  }
}

# The ingress targets the sidecar's gRPC port: fails.
resource "azurerm_container_app" "ingress_to_sidecar" {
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

  ingress {
    external_enabled = true
    target_port      = 3593
    traffic_weight {
      percentage      = 100
      latest_revision = true
    }
  }
}

# The ingress targets the sidecar's HTTP port: fails.
resource "azurerm_container_app" "ingress_to_sidecar_http" {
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

  ingress {
    external_enabled = true
    target_port      = 3592
    traffic_weight {
      percentage      = 100
      latest_revision = true
    }
  }
}
