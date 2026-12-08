# The self-test root of policy TAYZU_EDGE_001 (046 task 4.5, design D3; Q5):
# the edge is a Front Door Premium profile with an enabled endpoint. Read by
# apps/api/src/infra-edge.test.ts only; never applied, never part of infra/.

# Front Door Premium: passes.
resource "azurerm_cdn_frontdoor_profile" "premium" {
  name                = "afd-premium"
  resource_group_name = "rg"
  sku_name            = "Premium_AzureFrontDoor"
}

# Front Door Standard, which has no Private Link origin and no managed rule
# sets: fails.
resource "azurerm_cdn_frontdoor_profile" "standard" {
  name                = "afd-standard"
  resource_group_name = "rg"
  sku_name            = "Standard_AzureFrontDoor"
}

# The classic Front Door: fails.
resource "azurerm_frontdoor" "classic" {
  name                = "afd-classic"
  resource_group_name = "rg"

  routing_rule {
    name               = "route"
    accepted_protocols = ["Https"]
    patterns_to_match  = ["/*"]
    frontend_endpoints = ["frontend"]
    forwarding_configuration {
      forwarding_protocol = "HttpsOnly"
      backend_pool_name   = "backend"
    }
  }

  backend_pool_load_balancing {
    name = "load-balancing"
  }

  backend_pool_health_probe {
    name = "health-probe"
  }

  backend_pool {
    name = "backend"
    backend {
      host_header = "example.org"
      address     = "example.org"
      http_port   = 80
      https_port  = 443
    }
    load_balancing_name = "load-balancing"
    health_probe_name   = "health-probe"
  }

  frontend_endpoint {
    name      = "frontend"
    host_name = "afd-classic.azurefd.net"
  }
}

# An endpoint left enabled (the provider's default): passes.
resource "azurerm_cdn_frontdoor_endpoint" "default_enabled" {
  name                     = "afd-endpoint-default"
  cdn_frontdoor_profile_id = azurerm_cdn_frontdoor_profile.premium.id
}

# An endpoint enabled explicitly: passes.
resource "azurerm_cdn_frontdoor_endpoint" "enabled" {
  name                     = "afd-endpoint-enabled"
  cdn_frontdoor_profile_id = azurerm_cdn_frontdoor_profile.premium.id
  enabled                  = true
}

# A disabled endpoint: fails.
resource "azurerm_cdn_frontdoor_endpoint" "disabled" {
  name                     = "afd-endpoint-disabled"
  cdn_frontdoor_profile_id = azurerm_cdn_frontdoor_profile.premium.id
  enabled                  = false
}
