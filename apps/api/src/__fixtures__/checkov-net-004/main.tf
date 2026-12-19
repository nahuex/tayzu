# The self-test root of policy TAYZU_NET_004 (046 task 4.4, design D3, D6; N8,
# Q67): only tayzu-api and tayzu-otel-collector have external_enabled = true,
# and the collector admits only 10.20.0.0/23 (the Container Apps
# infrastructure subnet) and 10.20.4.0/24 (Cloud Shell's container subnet).
# Read by apps/api/src/infra-network.test.ts only; never applied, never part
# of infra/.

locals {
  environment_id = "/subscriptions/0/resourceGroups/rg/providers/Microsoft.App/managedEnvironments/cae"
}

# The API, reachable from the VNET (the Private Link origin): passes.
resource "azurerm_container_app" "api" {
  name                         = "tayzu-api"
  container_app_environment_id = local.environment_id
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

# The collector, reachable from the two subnets only: passes.
resource "azurerm_container_app" "collector" {
  name                         = "tayzu-otel-collector"
  container_app_environment_id = local.environment_id
  resource_group_name          = "rg"
  revision_mode                = "Single"

  template {
    container {
      name   = "otel-collector"
      image  = "mcr.microsoft.com/k8se/quickstart:latest"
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

# Another app with an environment-only ingress: passes.
resource "azurerm_container_app" "environment_only" {
  name                         = "tayzu-environment-only"
  container_app_environment_id = local.environment_id
  resource_group_name          = "rg"
  revision_mode                = "Single"

  template {
    container {
      name   = "worker"
      image  = "mcr.microsoft.com/k8se/quickstart:latest"
      cpu    = 0.25
      memory = "0.5Gi"
    }
  }

  ingress {
    external_enabled = false
    target_port      = 8080
    traffic_weight {
      percentage      = 100
      latest_revision = true
    }
  }
}

# Another app with no ingress at all: passes.
resource "azurerm_container_app" "no_ingress" {
  name                         = "tayzu-no-ingress"
  container_app_environment_id = local.environment_id
  resource_group_name          = "rg"
  revision_mode                = "Single"

  template {
    container {
      name   = "worker"
      image  = "mcr.microsoft.com/k8se/quickstart:latest"
      cpu    = 0.25
      memory = "0.5Gi"
    }
  }
}

# A third app reachable from the VNET: fails.
resource "azurerm_container_app" "third_external" {
  name                         = "tayzu-third"
  container_app_environment_id = local.environment_id
  resource_group_name          = "rg"
  revision_mode                = "Single"

  template {
    container {
      name   = "third"
      image  = "mcr.microsoft.com/k8se/quickstart:latest"
      cpu    = 0.25
      memory = "0.5Gi"
    }
  }

  ingress {
    external_enabled = true
    target_port      = 8080
    traffic_weight {
      percentage      = 100
      latest_revision = true
    }
  }
}

# The collector with no IP restriction (the whole VNET reaches it): fails.
resource "azurerm_container_app" "collector_unrestricted" {
  name                         = "tayzu-otel-collector"
  container_app_environment_id = local.environment_id
  resource_group_name          = "rg"
  revision_mode                = "Single"

  template {
    container {
      name   = "otel-collector"
      image  = "mcr.microsoft.com/k8se/quickstart:latest"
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
  }
}

# The collector admitting only the Container Apps subnet, not the operator
# path: fails.
resource "azurerm_container_app" "collector_no_operator" {
  name                         = "tayzu-otel-collector"
  container_app_environment_id = local.environment_id
  resource_group_name          = "rg"
  revision_mode                = "Single"

  template {
    container {
      name   = "otel-collector"
      image  = "mcr.microsoft.com/k8se/quickstart:latest"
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
  }
}

# The collector admitting a third range besides the two subnets: fails.
resource "azurerm_container_app" "collector_extra_range" {
  name                         = "tayzu-otel-collector"
  container_app_environment_id = local.environment_id
  resource_group_name          = "rg"
  revision_mode                = "Single"

  template {
    container {
      name   = "otel-collector"
      image  = "mcr.microsoft.com/k8se/quickstart:latest"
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
    ip_security_restriction {
      name             = "vnet"
      action           = "Allow"
      ip_address_range = "10.20.0.0/16"
    }
  }
}

# The collector admitting one subnet and another range: fails.
resource "azurerm_container_app" "collector_other_range" {
  name                         = "tayzu-otel-collector"
  container_app_environment_id = local.environment_id
  resource_group_name          = "rg"
  revision_mode                = "Single"

  template {
    container {
      name   = "otel-collector"
      image  = "mcr.microsoft.com/k8se/quickstart:latest"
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
      name             = "anywhere"
      action           = "Allow"
      ip_address_range = "0.0.0.0/0"
    }
  }
}

# The collector with Deny rules for the two subnets (so every other source is
# admitted): fails.
resource "azurerm_container_app" "collector_deny_rules" {
  name                         = "tayzu-otel-collector"
  container_app_environment_id = local.environment_id
  resource_group_name          = "rg"
  revision_mode                = "Single"

  template {
    container {
      name   = "otel-collector"
      image  = "mcr.microsoft.com/k8se/quickstart:latest"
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
      action           = "Deny"
      ip_address_range = "10.20.0.0/23"
    }
    ip_security_restriction {
      name             = "cloud-shell"
      action           = "Deny"
      ip_address_range = "10.20.4.0/24"
    }
  }
}
