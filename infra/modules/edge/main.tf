# The `edge` module of design D1 (046): the environment's only public
# endpoint (design D3; Q5, Q25, Q34, N7). Front Door Premium with one
# endpoint, the WAF policy, the custom domain with its managed certificate,
# and the Azure DNS zone with the domain's records. The custom domain, the
# endpoint, the zone and the records are in this one module because Checkov
# connects resources only within a module (policy TAYZU_EDGE_005). Front
# Door's diagnostic setting sits beside the profile for the same reason
# (design D10; policy TAYZU_MON_003).
#
# The zone is the public host name itself: the human delegates it from the
# Visma-owned parent zone in 049 (design D3), so the custom domain is the
# zone's apex, routed by an alias A record (a CNAME cannot sit at an apex).

# Premium: the only tier with Private Link origins and the managed WAF rule
# sets (design D3; policy TAYZU_EDGE_001).
resource "azurerm_cdn_frontdoor_profile" "this" {
  name                = "tayzu-edge"
  resource_group_name = var.resource_group_name
  sku_name            = "Premium_AzureFrontDoor"
}

# Front Door's access, health-probe and WAF logs to the environment's
# workspace (design D10; Q45; policy TAYZU_MON_003). Front Door Premium has no
# resource-specific table, so log_analytics_destination_type stays unset and
# the three categories land in AzureDiagnostics, kept at 365/730 days (Q56).
# Each category is named, never a category group, so the policy sees it.
resource "azurerm_monitor_diagnostic_setting" "this" {
  name                       = "tayzu-logs"
  target_resource_id         = azurerm_cdn_frontdoor_profile.this.id
  log_analytics_workspace_id = var.log_analytics_workspace_id

  enabled_log {
    category = "FrontDoorAccessLog"
  }
  enabled_log {
    category = "FrontDoorHealthProbeLog"
  }
  enabled_log {
    category = "FrontDoorWebApplicationFirewallLog"
  }
}

# The one endpoint. Its `*.azurefd.net` default domain serves nothing: the
# route is not linked to it (policy TAYZU_EDGE_006).
resource "azurerm_cdn_frontdoor_endpoint" "this" {
  name                     = "tayzu"
  cdn_frontdoor_profile_id = azurerm_cdn_frontdoor_profile.this.id
}

resource "azurerm_dns_zone" "public" {
  name                = var.public_host_name
  resource_group_name = var.resource_group_name
}

# A Front Door managed certificate, TLS 1.2 at least (design D3; policy
# TAYZU_EDGE_005).
resource "azurerm_cdn_frontdoor_custom_domain" "public" {
  name                     = "public"
  cdn_frontdoor_profile_id = azurerm_cdn_frontdoor_profile.this.id
  dns_zone_id              = azurerm_dns_zone.public.id
  host_name                = var.public_host_name

  tls {
    certificate_type = "ManagedCertificate"
    minimum_version  = "TLS12"
  }
}

# The domain-ownership validation record Front Door reads before it issues
# the managed certificate.
resource "azurerm_dns_txt_record" "public_validation" {
  name                = "_dnsauth"
  zone_name           = azurerm_dns_zone.public.name
  resource_group_name = var.resource_group_name
  ttl                 = 3600

  record {
    value = azurerm_cdn_frontdoor_custom_domain.public.validation_token
  }
}

# The custom domain resolves to the endpoint.
resource "azurerm_dns_a_record" "public" {
  name                = "@"
  zone_name           = azurerm_dns_zone.public.name
  resource_group_name = var.resource_group_name
  ttl                 = 3600
  target_resource_id  = azurerm_cdn_frontdoor_endpoint.this.id
}

resource "azurerm_cdn_frontdoor_origin_group" "api" {
  name                     = "api"
  cdn_frontdoor_profile_id = azurerm_cdn_frontdoor_profile.this.id

  load_balancing {}
}

# The API app, reached through Private Link to the internal environment only
# (design D3, Q25; policy TAYZU_EDGE_002), over HTTPS with the certificate
# name checked and a fixed host header, so a spoofed Host cannot reach
# another app (N7; policy TAYZU_EDGE_006). The connection is approved in 049.
# The host name and the host header are the API app's ingress host: its fixed
# name (Q70) under the environment's default domain, known before the app
# exists (N10). The template is written in both arguments rather than in a
# module local: once the alerts module gates its rules on
# workload_secrets_ready (Q104), Checkov 3.4.6 leaves such a local unrendered
# and TAYZU_EDGE_006 could no longer read the origin.
resource "azurerm_cdn_frontdoor_origin" "api" {
  name                           = "api"
  cdn_frontdoor_origin_group_id  = azurerm_cdn_frontdoor_origin_group.api.id
  host_name                      = "tayzu-api.${var.environment_default_domain}"
  origin_host_header             = "tayzu-api.${var.environment_default_domain}"
  certificate_name_check_enabled = true

  private_link {
    target_type            = "managedEnvironments"
    private_link_target_id = var.environment_id
    location               = var.location
  }
}

# HTTPS only: plain HTTP is answered with a redirect, the origin is reached
# over HTTPS, and only the custom domain serves (N7; policy TAYZU_EDGE_006).
resource "azurerm_cdn_frontdoor_route" "api" {
  name                            = "api"
  cdn_frontdoor_endpoint_id       = azurerm_cdn_frontdoor_endpoint.this.id
  cdn_frontdoor_origin_group_id   = azurerm_cdn_frontdoor_origin_group.api.id
  cdn_frontdoor_origin_ids        = [azurerm_cdn_frontdoor_origin.api.id]
  cdn_frontdoor_custom_domain_ids = [azurerm_cdn_frontdoor_custom_domain.public.id]
  patterns_to_match               = ["/*"]
  supported_protocols             = ["Http", "Https"]
  https_redirect_enabled          = true
  forwarding_protocol             = "HttpsOnly"
  link_to_default_domain          = false
}

# Prevention mode with body inspection, the managed rule sets at task 1.2's
# versions (policy TAYZU_EDGE_003), and the two rate-limit rules keyed on the
# socket address, Front Door's grouping when none is given (policy
# TAYZU_EDGE_004). The thresholds are per-environment variables tuned in 049
# (Q34). The application limiters stay the primary limits (002:619-622).
resource "azurerm_cdn_frontdoor_firewall_policy" "this" {
  name                       = "tayzuwaf"
  resource_group_name        = var.resource_group_name
  sku_name                   = "Premium_AzureFrontDoor"
  mode                       = "Prevention"
  request_body_check_enabled = true

  managed_rule {
    type    = "Microsoft_DefaultRuleSet"
    version = "2.2"
    action  = "Block"
  }

  managed_rule {
    type    = "Microsoft_BotManagerRuleSet"
    version = "1.1"
    action  = "Block"
  }

  # Every request, per address.
  custom_rule {
    name                           = "GlobalRateLimit"
    type                           = "RateLimitRule"
    action                         = "Block"
    priority                       = 100
    rate_limit_duration_in_minutes = 1
    rate_limit_threshold           = var.global_rate_limit_threshold

    match_condition {
      match_variable = "SocketAddr"
      operator       = "Any"
      match_values   = []
    }
  }

  # The hashed assets and the root build files (apps/api/src/web-static.ts).
  # "Contains", because Front Door's RequestUri may carry the scheme and host
  # before the path.
  custom_rule {
    name                           = "AssetsRateLimit"
    type                           = "RateLimitRule"
    action                         = "Block"
    priority                       = 200
    rate_limit_duration_in_minutes = 1
    rate_limit_threshold           = var.assets_rate_limit_threshold

    match_condition {
      match_variable = "RequestUri"
      operator       = "Contains"
      match_values   = ["/assets/", "/theme-init.js", "/favicon.svg"]
    }
  }
}

# The WAF policy covers every path of the custom domain (policy
# TAYZU_EDGE_003).
resource "azurerm_cdn_frontdoor_security_policy" "this" {
  name                     = "waf"
  cdn_frontdoor_profile_id = azurerm_cdn_frontdoor_profile.this.id

  security_policies {
    firewall {
      cdn_frontdoor_firewall_policy_id = azurerm_cdn_frontdoor_firewall_policy.this.id

      association {
        patterns_to_match = ["/*"]

        domain {
          cdn_frontdoor_domain_id = azurerm_cdn_frontdoor_custom_domain.public.id
        }
      }
    }
  }
}
