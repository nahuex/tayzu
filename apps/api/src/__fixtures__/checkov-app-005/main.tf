# The self-test root of policy TAYZU_APP_005 (046 task 6.6, design D6, D8;
# Q26, Q44, Q67): the collector runs one replica under its own user-assigned
# identity, behind an HTTPS ingress that is external inside the internal
# environment and admits only the Container Apps and Cloud Shell subnets.
# Read by apps/api/src/infra-containers.test.ts only; never applied, never
# part of infra/.

variable "otel_collector_image" {
  type    = string
  default = null
}

variable "collector_identity_id" {
  type = string
}

variable "api_identity_id" {
  type = string
}

variable "collector_allowed_ranges" {
  type = map(string)
  default = {
    container-apps = "10.20.0.0/23"
    cloud-shell    = "10.20.4.0/24"
  }
}

module "containers" {
  source = "./modules/containers"
}

# One replica, its own identity, the HTTPS ingress restricted to the two subnets: passes.
resource "azurerm_container_app" "compliant" {
  name                         = "tayzu-otel-collector"
  container_app_environment_id = "env"
  resource_group_name          = "rg"
  revision_mode                = "Single"

  identity {
    type         = "UserAssigned"
    identity_ids = [var.collector_identity_id]
  }

  template {
    min_replicas = 1
    max_replicas = 1

    container {
      name   = "otel-collector"
      image  = var.otel_collector_image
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

# The same with the HTTP transport and insecure connections off, stated: passes.
resource "azurerm_container_app" "explicit_https" {
  name                         = "tayzu-otel-collector"
  container_app_environment_id = "env"
  resource_group_name          = "rg"
  revision_mode                = "Single"

  identity {
    type         = "UserAssigned"
    identity_ids = [var.collector_identity_id]
  }

  template {
    min_replicas = 1
    max_replicas = 1

    container {
      name   = "otel-collector"
      image  = var.otel_collector_image
      cpu    = 0.5
      memory = "1Gi"
    }
  }

  ingress {
    external_enabled           = true
    target_port                = 4318
    transport                  = "http"
    allow_insecure_connections = false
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

# Another app (the API): not the collector, passes whatever its shape.
resource "azurerm_container_app" "not_the_collector" {
  name                         = "tayzu-api"
  container_app_environment_id = "env"
  resource_group_name          = "rg"
  revision_mode                = "Single"


  template {
    min_replicas = 1
    max_replicas = 3

    container {
      name   = "otel-collector"
      image  = var.otel_collector_image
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

# Scales to zero: fails.
resource "azurerm_container_app" "min_zero" {
  name                         = "tayzu-otel-collector"
  container_app_environment_id = "env"
  resource_group_name          = "rg"
  revision_mode                = "Single"

  identity {
    type         = "UserAssigned"
    identity_ids = [var.collector_identity_id]
  }

  template {
    min_replicas = 0
    max_replicas = 1

    container {
      name   = "otel-collector"
      image  = var.otel_collector_image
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

# The minimum left to the provider (zero): fails.
resource "azurerm_container_app" "min_unset" {
  name                         = "tayzu-otel-collector"
  container_app_environment_id = "env"
  resource_group_name          = "rg"
  revision_mode                = "Single"

  identity {
    type         = "UserAssigned"
    identity_ids = [var.collector_identity_id]
  }

  template {
    max_replicas = 1

    container {
      name   = "otel-collector"
      image  = var.otel_collector_image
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

# Two replicas at most, not one (Q44 keeps one): fails.
resource "azurerm_container_app" "max_two" {
  name                         = "tayzu-otel-collector"
  container_app_environment_id = "env"
  resource_group_name          = "rg"
  revision_mode                = "Single"

  identity {
    type         = "UserAssigned"
    identity_ids = [var.collector_identity_id]
  }

  template {
    min_replicas = 1
    max_replicas = 2

    container {
      name   = "otel-collector"
      image  = var.otel_collector_image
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

# The ceiling left to Azure's default of 10: fails.
resource "azurerm_container_app" "max_unset" {
  name                         = "tayzu-otel-collector"
  container_app_environment_id = "env"
  resource_group_name          = "rg"
  revision_mode                = "Single"

  identity {
    type         = "UserAssigned"
    identity_ids = [var.collector_identity_id]
  }

  template {
    min_replicas = 1

    container {
      name   = "otel-collector"
      image  = var.otel_collector_image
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

# No ingress, so nothing reaches it: fails.
resource "azurerm_container_app" "no_ingress" {
  name                         = "tayzu-otel-collector"
  container_app_environment_id = "env"
  resource_group_name          = "rg"
  revision_mode                = "Single"

  identity {
    type         = "UserAssigned"
    identity_ids = [var.collector_identity_id]
  }

  template {
    min_replicas = 1
    max_replicas = 1

    container {
      name   = "otel-collector"
      image  = var.otel_collector_image
      cpu    = 0.5
      memory = "1Gi"
    }
  }

}

# An environment-only ingress, which the VNET (Cloud Shell) cannot reach (Q67): fails.
resource "azurerm_container_app" "environment_only" {
  name                         = "tayzu-otel-collector"
  container_app_environment_id = "env"
  resource_group_name          = "rg"
  revision_mode                = "Single"

  identity {
    type         = "UserAssigned"
    identity_ids = [var.collector_identity_id]
  }

  template {
    min_replicas = 1
    max_replicas = 1

    container {
      name   = "otel-collector"
      image  = var.otel_collector_image
      cpu    = 0.5
      memory = "1Gi"
    }
  }

  ingress {
    external_enabled = false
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

# Insecure connections allowed, so plain HTTP is served: fails.
resource "azurerm_container_app" "insecure" {
  name                         = "tayzu-otel-collector"
  container_app_environment_id = "env"
  resource_group_name          = "rg"
  revision_mode                = "Single"

  identity {
    type         = "UserAssigned"
    identity_ids = [var.collector_identity_id]
  }

  template {
    min_replicas = 1
    max_replicas = 1

    container {
      name   = "otel-collector"
      image  = var.otel_collector_image
      cpu    = 0.5
      memory = "1Gi"
    }
  }

  ingress {
    external_enabled           = true
    target_port                = 4318
    allow_insecure_connections = true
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

# A TCP ingress, with no TLS termination: fails.
resource "azurerm_container_app" "tcp_transport" {
  name                         = "tayzu-otel-collector"
  container_app_environment_id = "env"
  resource_group_name          = "rg"
  revision_mode                = "Single"

  identity {
    type         = "UserAssigned"
    identity_ids = [var.collector_identity_id]
  }

  template {
    min_replicas = 1
    max_replicas = 1

    container {
      name   = "otel-collector"
      image  = var.otel_collector_image
      cpu    = 0.5
      memory = "1Gi"
    }
  }

  ingress {
    external_enabled = true
    target_port      = 4318
    exposed_port     = 4318
    transport        = "tcp"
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

# No IP restriction, so every source in the VNET reaches it: fails.
resource "azurerm_container_app" "no_restrictions" {
  name                         = "tayzu-otel-collector"
  container_app_environment_id = "env"
  resource_group_name          = "rg"
  revision_mode                = "Single"

  identity {
    type         = "UserAssigned"
    identity_ids = [var.collector_identity_id]
  }

  template {
    min_replicas = 1
    max_replicas = 1

    container {
      name   = "otel-collector"
      image  = var.otel_collector_image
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

# Only the Container Apps subnet, so the operator path cannot flush: fails.
resource "azurerm_container_app" "apps_subnet_only" {
  name                         = "tayzu-otel-collector"
  container_app_environment_id = "env"
  resource_group_name          = "rg"
  revision_mode                = "Single"

  identity {
    type         = "UserAssigned"
    identity_ids = [var.collector_identity_id]
  }

  template {
    min_replicas = 1
    max_replicas = 1

    container {
      name   = "otel-collector"
      image  = var.otel_collector_image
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

# Only the Cloud Shell subnet, so the workloads cannot export: fails.
resource "azurerm_container_app" "shell_subnet_only" {
  name                         = "tayzu-otel-collector"
  container_app_environment_id = "env"
  resource_group_name          = "rg"
  revision_mode                = "Single"

  identity {
    type         = "UserAssigned"
    identity_ids = [var.collector_identity_id]
  }

  template {
    min_replicas = 1
    max_replicas = 1

    container {
      name   = "otel-collector"
      image  = var.otel_collector_image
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
      name             = "cloud-shell"
      action           = "Allow"
      ip_address_range = "10.20.4.0/24"
    }
  }
}

# A third range, the private-endpoint subnet: fails.
resource "azurerm_container_app" "extra_subnet" {
  name                         = "tayzu-otel-collector"
  container_app_environment_id = "env"
  resource_group_name          = "rg"
  revision_mode                = "Single"

  identity {
    type         = "UserAssigned"
    identity_ids = [var.collector_identity_id]
  }

  template {
    min_replicas = 1
    max_replicas = 1

    container {
      name   = "otel-collector"
      image  = var.otel_collector_image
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
      name             = "private-endpoints"
      action           = "Allow"
      ip_address_range = "10.20.3.0/24"
    }
  }
}

# The database subnet in place of Cloud Shell: fails.
resource "azurerm_container_app" "wrong_range" {
  name                         = "tayzu-otel-collector"
  container_app_environment_id = "env"
  resource_group_name          = "rg"
  revision_mode                = "Single"

  identity {
    type         = "UserAssigned"
    identity_ids = [var.collector_identity_id]
  }

  template {
    min_replicas = 1
    max_replicas = 1

    container {
      name   = "otel-collector"
      image  = var.otel_collector_image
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
      ip_address_range = "10.20.2.0/24"
    }
  }
}

# A Deny rule in place of an Allow (a Deny list admits every other source): fails.
resource "azurerm_container_app" "deny_rule" {
  name                         = "tayzu-otel-collector"
  container_app_environment_id = "env"
  resource_group_name          = "rg"
  revision_mode                = "Single"

  identity {
    type         = "UserAssigned"
    identity_ids = [var.collector_identity_id]
  }

  template {
    min_replicas = 1
    max_replicas = 1

    container {
      name   = "otel-collector"
      image  = var.otel_collector_image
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
      action           = "Deny"
      ip_address_range = "10.20.4.0/24"
    }
  }
}

# The restrictions from a dynamic block, which Checkov does not expand: fails.
resource "azurerm_container_app" "dynamic_restrictions" {
  name                         = "tayzu-otel-collector"
  container_app_environment_id = "env"
  resource_group_name          = "rg"
  revision_mode                = "Single"

  identity {
    type         = "UserAssigned"
    identity_ids = [var.collector_identity_id]
  }

  template {
    min_replicas = 1
    max_replicas = 1

    container {
      name   = "otel-collector"
      image  = var.otel_collector_image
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
    dynamic "ip_security_restriction" {
      for_each = var.collector_allowed_ranges
      content {
        name             = ip_security_restriction.key
        action           = "Allow"
        ip_address_range = ip_security_restriction.value
      }
    }
  }
}

# No identity: fails.
resource "azurerm_container_app" "no_identity" {
  name                         = "tayzu-otel-collector"
  container_app_environment_id = "env"
  resource_group_name          = "rg"
  revision_mode                = "Single"


  template {
    min_replicas = 1
    max_replicas = 1

    container {
      name   = "otel-collector"
      image  = var.otel_collector_image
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

# A system-assigned identity, not its own user-assigned one: fails.
resource "azurerm_container_app" "system_assigned" {
  name                         = "tayzu-otel-collector"
  container_app_environment_id = "env"
  resource_group_name          = "rg"
  revision_mode                = "Single"

  identity {
    type = "SystemAssigned"
  }

  template {
    min_replicas = 1
    max_replicas = 1

    container {
      name   = "otel-collector"
      image  = var.otel_collector_image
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

# A system-assigned identity beside the user-assigned one: fails.
resource "azurerm_container_app" "both_identity_kinds" {
  name                         = "tayzu-otel-collector"
  container_app_environment_id = "env"
  resource_group_name          = "rg"
  revision_mode                = "Single"

  identity {
    type         = "SystemAssigned, UserAssigned"
    identity_ids = [var.collector_identity_id]
  }

  template {
    min_replicas = 1
    max_replicas = 1

    container {
      name   = "otel-collector"
      image  = var.otel_collector_image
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

# Two user-assigned identities, one shared: fails.
resource "azurerm_container_app" "two_identities" {
  name                         = "tayzu-otel-collector"
  container_app_environment_id = "env"
  resource_group_name          = "rg"
  revision_mode                = "Single"

  identity {
    type         = "UserAssigned"
    identity_ids = [var.collector_identity_id, var.api_identity_id]
  }

  template {
    min_replicas = 1
    max_replicas = 1

    container {
      name   = "otel-collector"
      image  = var.otel_collector_image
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
