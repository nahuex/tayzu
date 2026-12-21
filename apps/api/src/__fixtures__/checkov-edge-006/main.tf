# The self-test root of policy TAYZU_EDGE_006 (046 task 4.5, design D3; N7):
# an HTTPS-only route with a redirect, HttpsOnly forwarding, no default
# domain and the custom domain; an origin with the certificate name check and
# the API app's host name as both its host name and its host header. Read by
# apps/api/src/infra-edge.test.ts only; never applied, never part of infra/.

locals {
  profile_id      = "/subscriptions/0/resourceGroups/rg/providers/Microsoft.Cdn/profiles/afd"
  origin_group_id = "/subscriptions/0/resourceGroups/rg/providers/Microsoft.Cdn/profiles/afd/originGroups/api"
}

module "containers" {
  source = "./modules/containers"
}

resource "azurerm_cdn_frontdoor_endpoint" "this" {
  name                     = "afd-endpoint"
  cdn_frontdoor_profile_id = local.profile_id
}

resource "azurerm_cdn_frontdoor_custom_domain" "public" {
  name                     = "public"
  cdn_frontdoor_profile_id = local.profile_id
  host_name                = "tayzu.example.org"

  tls {
    certificate_type = "ManagedCertificate"
    minimum_version  = "TLS12"
  }
}

# HTTPS only with a redirect, HttpsOnly forwarding, no default domain, the
# custom domain: passes.
resource "azurerm_cdn_frontdoor_route" "https_only" {
  name                            = "https-only"
  cdn_frontdoor_endpoint_id       = azurerm_cdn_frontdoor_endpoint.this.id
  cdn_frontdoor_origin_group_id   = local.origin_group_id
  cdn_frontdoor_custom_domain_ids = [azurerm_cdn_frontdoor_custom_domain.public.id]
  patterns_to_match               = ["/*"]
  supported_protocols             = ["Http", "Https"]
  https_redirect_enabled          = true
  forwarding_protocol             = "HttpsOnly"
  link_to_default_domain          = false
}

# HTTPS only, but plain HTTP is refused instead of redirected: fails.
resource "azurerm_cdn_frontdoor_route" "no_http_redirect" {
  name                            = "no-http-redirect"
  cdn_frontdoor_endpoint_id       = azurerm_cdn_frontdoor_endpoint.this.id
  cdn_frontdoor_origin_group_id   = local.origin_group_id
  cdn_frontdoor_custom_domain_ids = [azurerm_cdn_frontdoor_custom_domain.public.id]
  patterns_to_match               = ["/*"]
  supported_protocols             = ["Https"]
  https_redirect_enabled          = false
  forwarding_protocol             = "HttpsOnly"
  link_to_default_domain          = false
}

# Plain HTTP served without a redirect: fails.
resource "azurerm_cdn_frontdoor_route" "http_served" {
  name                            = "http-served"
  cdn_frontdoor_endpoint_id       = azurerm_cdn_frontdoor_endpoint.this.id
  cdn_frontdoor_origin_group_id   = local.origin_group_id
  cdn_frontdoor_custom_domain_ids = [azurerm_cdn_frontdoor_custom_domain.public.id]
  patterns_to_match               = ["/*"]
  supported_protocols             = ["Http", "Https"]
  https_redirect_enabled          = false
  forwarding_protocol             = "HttpsOnly"
  link_to_default_domain          = false
}

# Forwarding with the client's protocol: fails.
resource "azurerm_cdn_frontdoor_route" "match_request" {
  name                            = "match-request"
  cdn_frontdoor_endpoint_id       = azurerm_cdn_frontdoor_endpoint.this.id
  cdn_frontdoor_origin_group_id   = local.origin_group_id
  cdn_frontdoor_custom_domain_ids = [azurerm_cdn_frontdoor_custom_domain.public.id]
  patterns_to_match               = ["/*"]
  supported_protocols             = ["Http", "Https"]
  https_redirect_enabled          = true
  forwarding_protocol             = "MatchRequest"
  link_to_default_domain          = false
}

# Forwarding over plain HTTP: fails.
resource "azurerm_cdn_frontdoor_route" "http_to_origin" {
  name                            = "http-to-origin"
  cdn_frontdoor_endpoint_id       = azurerm_cdn_frontdoor_endpoint.this.id
  cdn_frontdoor_origin_group_id   = local.origin_group_id
  cdn_frontdoor_custom_domain_ids = [azurerm_cdn_frontdoor_custom_domain.public.id]
  patterns_to_match               = ["/*"]
  supported_protocols             = ["Http", "Https"]
  https_redirect_enabled          = true
  forwarding_protocol             = "HttpOnly"
  link_to_default_domain          = false
}

# The forwarding protocol left to the provider's default: fails.
resource "azurerm_cdn_frontdoor_route" "forwarding_default" {
  name                            = "forwarding-default"
  cdn_frontdoor_endpoint_id       = azurerm_cdn_frontdoor_endpoint.this.id
  cdn_frontdoor_origin_group_id   = local.origin_group_id
  cdn_frontdoor_custom_domain_ids = [azurerm_cdn_frontdoor_custom_domain.public.id]
  patterns_to_match               = ["/*"]
  supported_protocols             = ["Http", "Https"]
  https_redirect_enabled          = true
  link_to_default_domain          = false
}

# The route also on the *.azurefd.net default domain: fails.
resource "azurerm_cdn_frontdoor_route" "default_domain" {
  name                            = "default-domain"
  cdn_frontdoor_endpoint_id       = azurerm_cdn_frontdoor_endpoint.this.id
  cdn_frontdoor_origin_group_id   = local.origin_group_id
  cdn_frontdoor_custom_domain_ids = [azurerm_cdn_frontdoor_custom_domain.public.id]
  patterns_to_match               = ["/*"]
  supported_protocols             = ["Http", "Https"]
  https_redirect_enabled          = true
  forwarding_protocol             = "HttpsOnly"
  link_to_default_domain          = true
}

# The default domain left to the provider's default (true): fails.
resource "azurerm_cdn_frontdoor_route" "default_domain_unset" {
  name                            = "default-domain-unset"
  cdn_frontdoor_endpoint_id       = azurerm_cdn_frontdoor_endpoint.this.id
  cdn_frontdoor_origin_group_id   = local.origin_group_id
  cdn_frontdoor_custom_domain_ids = [azurerm_cdn_frontdoor_custom_domain.public.id]
  patterns_to_match               = ["/*"]
  supported_protocols             = ["Http", "Https"]
  https_redirect_enabled          = true
  forwarding_protocol             = "HttpsOnly"
}

# A disabled route: fails.
resource "azurerm_cdn_frontdoor_route" "disabled" {
  name                            = "disabled"
  cdn_frontdoor_endpoint_id       = azurerm_cdn_frontdoor_endpoint.this.id
  cdn_frontdoor_origin_group_id   = local.origin_group_id
  cdn_frontdoor_custom_domain_ids = [azurerm_cdn_frontdoor_custom_domain.public.id]
  patterns_to_match               = ["/*"]
  supported_protocols             = ["Http", "Https"]
  https_redirect_enabled          = true
  forwarding_protocol             = "HttpsOnly"
  link_to_default_domain          = false
  enabled                         = false
}

# No custom domain, so the route serves nothing: fails.
resource "azurerm_cdn_frontdoor_route" "no_custom_domain" {
  name                          = "no-custom-domain"
  cdn_frontdoor_endpoint_id     = azurerm_cdn_frontdoor_endpoint.this.id
  cdn_frontdoor_origin_group_id = local.origin_group_id
  patterns_to_match             = ["/*"]
  supported_protocols           = ["Http", "Https"]
  https_redirect_enabled        = true
  forwarding_protocol           = "HttpsOnly"
  link_to_default_domain        = false
}

# The API app's host name, from its fixed name and the environment's default
# domain, as host name and host header, name check on: passes.
resource "azurerm_cdn_frontdoor_origin" "api_host_name" {
  name                           = "api-host-name"
  cdn_frontdoor_origin_group_id  = local.origin_group_id
  host_name                      = module.containers.api_host_name
  origin_host_header             = module.containers.api_host_name
  certificate_name_check_enabled = true
}

# The API app's ingress FQDN, read from the app: passes.
resource "azurerm_cdn_frontdoor_origin" "api_fqdn" {
  name                           = "api-fqdn"
  cdn_frontdoor_origin_group_id  = local.origin_group_id
  host_name                      = module.containers.api_fqdn
  origin_host_header             = module.containers.api_fqdn
  certificate_name_check_enabled = true
}

# The origin certificate name check off: fails.
resource "azurerm_cdn_frontdoor_origin" "no_name_check" {
  name                           = "no-name-check"
  cdn_frontdoor_origin_group_id  = local.origin_group_id
  host_name                      = module.containers.api_host_name
  origin_host_header             = module.containers.api_host_name
  certificate_name_check_enabled = false
}

# No fixed host header: fails.
resource "azurerm_cdn_frontdoor_origin" "host_header_unset" {
  name                           = "host-header-unset"
  cdn_frontdoor_origin_group_id  = local.origin_group_id
  host_name                      = module.containers.api_host_name
  certificate_name_check_enabled = true
}

# The host header of another app: fails.
resource "azurerm_cdn_frontdoor_origin" "host_header_other_app" {
  name                           = "host-header-other-app"
  cdn_frontdoor_origin_group_id  = local.origin_group_id
  host_name                      = module.containers.api_host_name
  origin_host_header             = module.containers.collector_host_name
  certificate_name_check_enabled = true
}

# Another app's host name: fails.
resource "azurerm_cdn_frontdoor_origin" "host_name_other_app" {
  name                           = "host-name-other-app"
  cdn_frontdoor_origin_group_id  = local.origin_group_id
  host_name                      = module.containers.collector_host_name
  origin_host_header             = module.containers.api_host_name
  certificate_name_check_enabled = true
}

# A literal host header, not the app's: fails.
resource "azurerm_cdn_frontdoor_origin" "host_header_literal" {
  name                           = "host-header-literal"
  cdn_frontdoor_origin_group_id  = local.origin_group_id
  host_name                      = module.containers.api_host_name
  origin_host_header             = "tayzu-api.example.org"
  certificate_name_check_enabled = true
}

# One revision's FQDN, not the app's: fails.
resource "azurerm_cdn_frontdoor_origin" "latest_revision" {
  name                           = "latest-revision"
  cdn_frontdoor_origin_group_id  = local.origin_group_id
  host_name                      = module.containers.api_latest_revision_fqdn
  origin_host_header             = module.containers.api_latest_revision_fqdn
  certificate_name_check_enabled = true
}
