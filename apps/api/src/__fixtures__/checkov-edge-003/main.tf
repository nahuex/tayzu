# The self-test root of policy TAYZU_EDGE_003 (046 task 4.5, design D3; task
# 1.2's rule sets): the WAF policy is in prevention mode with body inspection,
# Microsoft_DefaultRuleSet 2.2 (Block) and Microsoft_BotManagerRuleSet 1.1,
# and the security policy attaches it to the custom domain. Read by
# apps/api/src/infra-edge.test.ts only; never applied, never part of infra/.

locals {
  profile_id = "/subscriptions/0/resourceGroups/rg/providers/Microsoft.Cdn/profiles/afd"
}

# Prevention, body inspection, both rule sets: passes.
resource "azurerm_cdn_frontdoor_firewall_policy" "prevention" {
  name                       = "wafprevention"
  resource_group_name        = "rg"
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
}

# Detection mode, which only logs: fails.
resource "azurerm_cdn_frontdoor_firewall_policy" "detection" {
  name                       = "wafdetection"
  resource_group_name        = "rg"
  sku_name                   = "Premium_AzureFrontDoor"
  mode                       = "Detection"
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
}

# Body inspection off: fails.
resource "azurerm_cdn_frontdoor_firewall_policy" "body_check_off" {
  name                       = "wafbodycheckoff"
  resource_group_name        = "rg"
  sku_name                   = "Premium_AzureFrontDoor"
  mode                       = "Prevention"
  request_body_check_enabled = false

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
}

# Body inspection left to the provider's default: fails (D2: declared).
resource "azurerm_cdn_frontdoor_firewall_policy" "body_check_unset" {
  name                = "wafbodycheckunset"
  resource_group_name = "rg"
  sku_name            = "Premium_AzureFrontDoor"
  mode                = "Prevention"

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
}

# A disabled policy: fails.
resource "azurerm_cdn_frontdoor_firewall_policy" "disabled" {
  name                       = "wafdisabled"
  resource_group_name        = "rg"
  sku_name                   = "Premium_AzureFrontDoor"
  mode                       = "Prevention"
  enabled                    = false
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
}

# The Standard tier: fails.
resource "azurerm_cdn_frontdoor_firewall_policy" "standard" {
  name                       = "wafstandard"
  resource_group_name        = "rg"
  sku_name                   = "Standard_AzureFrontDoor"
  mode                       = "Prevention"
  request_body_check_enabled = true
}

# No default rule set: fails.
resource "azurerm_cdn_frontdoor_firewall_policy" "no_default_rule_set" {
  name                       = "wafnodefault"
  resource_group_name        = "rg"
  sku_name                   = "Premium_AzureFrontDoor"
  mode                       = "Prevention"
  request_body_check_enabled = true

  managed_rule {
    type    = "Microsoft_BotManagerRuleSet"
    version = "1.1"
    action  = "Block"
  }
}

# The default rule set at another version than task 1.2's: fails.
resource "azurerm_cdn_frontdoor_firewall_policy" "default_rule_set_other_version" {
  name                       = "wafdefaultotherversion"
  resource_group_name        = "rg"
  sku_name                   = "Premium_AzureFrontDoor"
  mode                       = "Prevention"
  request_body_check_enabled = true

  managed_rule {
    type    = "Microsoft_DefaultRuleSet"
    version = "1.1"
    action  = "Block"
  }

  managed_rule {
    type    = "Microsoft_BotManagerRuleSet"
    version = "1.1"
    action  = "Block"
  }
}

# The default rule set only logging: fails.
resource "azurerm_cdn_frontdoor_firewall_policy" "default_rule_set_log" {
  name                       = "wafdefaultlog"
  resource_group_name        = "rg"
  sku_name                   = "Premium_AzureFrontDoor"
  mode                       = "Prevention"
  request_body_check_enabled = true

  managed_rule {
    type    = "Microsoft_DefaultRuleSet"
    version = "2.2"
    action  = "Log"
  }

  managed_rule {
    type    = "Microsoft_BotManagerRuleSet"
    version = "1.1"
    action  = "Block"
  }
}

# No bot manager rule set: fails.
resource "azurerm_cdn_frontdoor_firewall_policy" "no_bot_rule_set" {
  name                       = "wafnobot"
  resource_group_name        = "rg"
  sku_name                   = "Premium_AzureFrontDoor"
  mode                       = "Prevention"
  request_body_check_enabled = true

  managed_rule {
    type    = "Microsoft_DefaultRuleSet"
    version = "2.2"
    action  = "Block"
  }
}

# The bot manager rule set at another version than task 1.2's: fails.
resource "azurerm_cdn_frontdoor_firewall_policy" "bot_rule_set_other_version" {
  name                       = "wafbototherversion"
  resource_group_name        = "rg"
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
    version = "1.0"
    action  = "Block"
  }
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

# The WAF policy on the custom domain, for every path: passes.
resource "azurerm_cdn_frontdoor_security_policy" "custom_domain" {
  name                     = "custom-domain"
  cdn_frontdoor_profile_id = local.profile_id

  security_policies {
    firewall {
      cdn_frontdoor_firewall_policy_id = azurerm_cdn_frontdoor_firewall_policy.prevention.id
      association {
        patterns_to_match = ["/*"]
        domain {
          cdn_frontdoor_domain_id = azurerm_cdn_frontdoor_custom_domain.public.id
        }
      }
    }
  }
}

# The WAF policy on some paths only: fails.
resource "azurerm_cdn_frontdoor_security_policy" "some_paths" {
  name                     = "some-paths"
  cdn_frontdoor_profile_id = local.profile_id

  security_policies {
    firewall {
      cdn_frontdoor_firewall_policy_id = azurerm_cdn_frontdoor_firewall_policy.prevention.id
      association {
        patterns_to_match = ["/v1/*"]
        domain {
          cdn_frontdoor_domain_id = azurerm_cdn_frontdoor_custom_domain.public.id
        }
      }
    }
  }
}

# The WAF policy on a domain the IaC does not declare (a literal id, for
# example the default endpoint's): fails.
resource "azurerm_cdn_frontdoor_security_policy" "other_domain" {
  name                     = "other-domain"
  cdn_frontdoor_profile_id = local.profile_id

  security_policies {
    firewall {
      cdn_frontdoor_firewall_policy_id = azurerm_cdn_frontdoor_firewall_policy.prevention.id
      association {
        patterns_to_match = ["/*"]
        domain {
          cdn_frontdoor_domain_id = "/subscriptions/0/resourceGroups/rg/providers/Microsoft.Cdn/profiles/afd/afdEndpoints/default"
        }
      }
    }
  }
}

# A firewall policy the IaC does not declare (a literal id): fails.
resource "azurerm_cdn_frontdoor_security_policy" "other_firewall_policy" {
  name                     = "other-firewall-policy"
  cdn_frontdoor_profile_id = local.profile_id

  security_policies {
    firewall {
      cdn_frontdoor_firewall_policy_id = "/subscriptions/0/resourceGroups/rg/providers/Microsoft.Network/frontDoorWebApplicationFirewallPolicies/other"
      association {
        patterns_to_match = ["/*"]
        domain {
          cdn_frontdoor_domain_id = azurerm_cdn_frontdoor_custom_domain.public.id
        }
      }
    }
  }
}
