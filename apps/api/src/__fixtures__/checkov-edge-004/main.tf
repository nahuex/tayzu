# The self-test root of policy TAYZU_EDGE_004 (046 task 4.5, design D3; Q34):
# the WAF policy has the global rate-limit rule and the stricter rule for the
# hashed assets and root build files, with thresholds from variables. Read by
# apps/api/src/infra-edge.test.ts only, with fixture.tfvars.json and with a
# sentinel copy of it (fixture policy sentinel-checks/TAYZU_EDGE_904.yaml);
# never applied, never part of infra/.

variable "waf_global_rate_limit_threshold" {
  type = number
}

variable "waf_assets_rate_limit_threshold" {
  type = number
}

# Both rules, thresholds from the root's variables through a module: passes,
# and follows the sentinel values.
module "edge" {
  source = "./modules/edge"

  global_rate_limit_threshold = var.waf_global_rate_limit_threshold
  assets_rate_limit_threshold = var.waf_assets_rate_limit_threshold
}

# Both rules, thresholds from the root's variables: passes, and follows the
# sentinel values.
resource "azurerm_cdn_frontdoor_firewall_policy" "from_variables" {
  name                       = "waffromvariables"
  resource_group_name        = "rg"
  sku_name                   = "Premium_AzureFrontDoor"
  mode                       = "Prevention"
  request_body_check_enabled = true

  custom_rule {
    name                           = "global"
    type                           = "RateLimitRule"
    action                         = "Block"
    priority                       = 20
    rate_limit_duration_in_minutes = 1
    rate_limit_threshold           = var.waf_global_rate_limit_threshold
    match_condition {
      match_variable = "SocketAddr"
      operator       = "Any"
      match_values   = []
    }
  }

  custom_rule {
    name                           = "assets"
    type                           = "RateLimitRule"
    action                         = "Block"
    priority                       = 10
    enabled                        = true
    rate_limit_duration_in_minutes = 1
    rate_limit_threshold           = var.waf_assets_rate_limit_threshold
    match_condition {
      match_variable = "RequestUri"
      operator       = "Contains"
      match_values   = ["/assets/", "/theme-init.js", "/favicon.svg"]
    }
  }
}

# Both rules with literal thresholds equal to Q34's values: passes the
# policy, but the sentinel run flags it (not from variables).
resource "azurerm_cdn_frontdoor_firewall_policy" "literal_thresholds" {
  name                       = "wafliteralthresholds"
  resource_group_name        = "rg"
  sku_name                   = "Premium_AzureFrontDoor"
  mode                       = "Prevention"
  request_body_check_enabled = true

  custom_rule {
    name                           = "global"
    type                           = "RateLimitRule"
    action                         = "Block"
    priority                       = 20
    rate_limit_duration_in_minutes = 1
    rate_limit_threshold           = 1000
    match_condition {
      match_variable = "SocketAddr"
      operator       = "Any"
      match_values   = []
    }
  }

  custom_rule {
    name                           = "assets"
    type                           = "RateLimitRule"
    action                         = "Block"
    priority                       = 10
    rate_limit_duration_in_minutes = 1
    rate_limit_threshold           = 300
    match_condition {
      match_variable = "RequestUri"
      operator       = "Contains"
      match_values   = ["/assets/", "/theme-init.js", "/favicon.svg"]
    }
  }
}

# Both rules, each reading the other's variable: passes the policy, but the
# sentinel run flags it.
resource "azurerm_cdn_frontdoor_firewall_policy" "swapped_variables" {
  name                       = "wafswappedvariables"
  resource_group_name        = "rg"
  sku_name                   = "Premium_AzureFrontDoor"
  mode                       = "Prevention"
  request_body_check_enabled = true

  custom_rule {
    name                           = "global"
    type                           = "RateLimitRule"
    action                         = "Block"
    priority                       = 20
    rate_limit_duration_in_minutes = 1
    rate_limit_threshold           = var.waf_assets_rate_limit_threshold
    match_condition {
      match_variable = "SocketAddr"
      operator       = "Any"
      match_values   = []
    }
  }

  custom_rule {
    name                           = "assets"
    type                           = "RateLimitRule"
    action                         = "Block"
    priority                       = 10
    rate_limit_duration_in_minutes = 1
    rate_limit_threshold           = var.waf_global_rate_limit_threshold
    match_condition {
      match_variable = "RequestUri"
      operator       = "Contains"
      match_values   = ["/assets/", "/theme-init.js", "/favicon.svg"]
    }
  }
}

# No rate-limit rule at all: fails.
resource "azurerm_cdn_frontdoor_firewall_policy" "no_rules" {
  name                       = "wafnorules"
  resource_group_name        = "rg"
  sku_name                   = "Premium_AzureFrontDoor"
  mode                       = "Prevention"
  request_body_check_enabled = true
}

# Only the assets rule: fails.
resource "azurerm_cdn_frontdoor_firewall_policy" "no_global_rule" {
  name                       = "wafnoglobal"
  resource_group_name        = "rg"
  sku_name                   = "Premium_AzureFrontDoor"
  mode                       = "Prevention"
  request_body_check_enabled = true

  custom_rule {
    name                           = "assets"
    type                           = "RateLimitRule"
    action                         = "Block"
    priority                       = 10
    rate_limit_duration_in_minutes = 1
    rate_limit_threshold           = var.waf_assets_rate_limit_threshold
    match_condition {
      match_variable = "RequestUri"
      operator       = "Contains"
      match_values   = ["/assets/", "/theme-init.js", "/favicon.svg"]
    }
  }
}

# Only the global rule: fails.
resource "azurerm_cdn_frontdoor_firewall_policy" "no_assets_rule" {
  name                       = "wafnoassets"
  resource_group_name        = "rg"
  sku_name                   = "Premium_AzureFrontDoor"
  mode                       = "Prevention"
  request_body_check_enabled = true

  custom_rule {
    name                           = "global"
    type                           = "RateLimitRule"
    action                         = "Block"
    priority                       = 20
    rate_limit_duration_in_minutes = 1
    rate_limit_threshold           = var.waf_global_rate_limit_threshold
    match_condition {
      match_variable = "SocketAddr"
      operator       = "Any"
      match_values   = []
    }
  }
}

# A global rule that only logs: fails.
resource "azurerm_cdn_frontdoor_firewall_policy" "global_log_only" {
  name                       = "wafgloballog"
  resource_group_name        = "rg"
  sku_name                   = "Premium_AzureFrontDoor"
  mode                       = "Prevention"
  request_body_check_enabled = true

  custom_rule {
    name                           = "global"
    type                           = "RateLimitRule"
    action                         = "Log"
    priority                       = 20
    rate_limit_duration_in_minutes = 1
    rate_limit_threshold           = var.waf_global_rate_limit_threshold
    match_condition {
      match_variable = "SocketAddr"
      operator       = "Any"
      match_values   = []
    }
  }

  custom_rule {
    name                           = "assets"
    type                           = "RateLimitRule"
    action                         = "Block"
    priority                       = 10
    rate_limit_duration_in_minutes = 1
    rate_limit_threshold           = var.waf_assets_rate_limit_threshold
    match_condition {
      match_variable = "RequestUri"
      operator       = "Contains"
      match_values   = ["/assets/", "/theme-init.js", "/favicon.svg"]
    }
  }
}

# A global rule over 5 minutes, not per minute: fails.
resource "azurerm_cdn_frontdoor_firewall_policy" "global_five_minutes" {
  name                       = "wafglobalfiveminutes"
  resource_group_name        = "rg"
  sku_name                   = "Premium_AzureFrontDoor"
  mode                       = "Prevention"
  request_body_check_enabled = true

  custom_rule {
    name                           = "global"
    type                           = "RateLimitRule"
    action                         = "Block"
    priority                       = 20
    rate_limit_duration_in_minutes = 5
    rate_limit_threshold           = var.waf_global_rate_limit_threshold
    match_condition {
      match_variable = "SocketAddr"
      operator       = "Any"
      match_values   = []
    }
  }

  custom_rule {
    name                           = "assets"
    type                           = "RateLimitRule"
    action                         = "Block"
    priority                       = 10
    rate_limit_duration_in_minutes = 1
    rate_limit_threshold           = var.waf_assets_rate_limit_threshold
    match_condition {
      match_variable = "RequestUri"
      operator       = "Contains"
      match_values   = ["/assets/", "/theme-init.js", "/favicon.svg"]
    }
  }
}

# A "global" rule narrowed by a second condition (only /v1): fails.
resource "azurerm_cdn_frontdoor_firewall_policy" "global_narrowed" {
  name                       = "wafglobalnarrowed"
  resource_group_name        = "rg"
  sku_name                   = "Premium_AzureFrontDoor"
  mode                       = "Prevention"
  request_body_check_enabled = true

  custom_rule {
    name                           = "global"
    type                           = "RateLimitRule"
    action                         = "Block"
    priority                       = 20
    rate_limit_duration_in_minutes = 1
    rate_limit_threshold           = var.waf_global_rate_limit_threshold
    match_condition {
      match_variable = "SocketAddr"
      operator       = "Any"
      match_values   = []
    }
    match_condition {
      match_variable = "RequestUri"
      operator       = "Contains"
      match_values   = ["/v1/"]
    }
  }

  custom_rule {
    name                           = "assets"
    type                           = "RateLimitRule"
    action                         = "Block"
    priority                       = 10
    rate_limit_duration_in_minutes = 1
    rate_limit_threshold           = var.waf_assets_rate_limit_threshold
    match_condition {
      match_variable = "RequestUri"
      operator       = "Contains"
      match_values   = ["/assets/", "/theme-init.js", "/favicon.svg"]
    }
  }
}

# A global rule whose only condition is negated, so it matches nothing: fails.
resource "azurerm_cdn_frontdoor_firewall_policy" "global_negated" {
  name                       = "wafglobalnegated"
  resource_group_name        = "rg"
  sku_name                   = "Premium_AzureFrontDoor"
  mode                       = "Prevention"
  request_body_check_enabled = true

  custom_rule {
    name                           = "global"
    type                           = "RateLimitRule"
    action                         = "Block"
    priority                       = 20
    rate_limit_duration_in_minutes = 1
    rate_limit_threshold           = var.waf_global_rate_limit_threshold
    match_condition {
      match_variable     = "SocketAddr"
      operator           = "Any"
      negation_condition = true
      match_values       = []
    }
  }

  custom_rule {
    name                           = "assets"
    type                           = "RateLimitRule"
    action                         = "Block"
    priority                       = 10
    rate_limit_duration_in_minutes = 1
    rate_limit_threshold           = var.waf_assets_rate_limit_threshold
    match_condition {
      match_variable = "RequestUri"
      operator       = "Contains"
      match_values   = ["/assets/", "/theme-init.js", "/favicon.svg"]
    }
  }
}

# The global rule as a match rule, which blocks every request instead of
# limiting it: fails.
resource "azurerm_cdn_frontdoor_firewall_policy" "global_match_rule" {
  name                       = "wafglobalmatchrule"
  resource_group_name        = "rg"
  sku_name                   = "Premium_AzureFrontDoor"
  mode                       = "Prevention"
  request_body_check_enabled = true

  custom_rule {
    name     = "global"
    type     = "MatchRule"
    action   = "Block"
    priority = 20
    match_condition {
      match_variable = "SocketAddr"
      operator       = "Any"
      match_values   = []
    }
  }

  custom_rule {
    name                           = "assets"
    type                           = "RateLimitRule"
    action                         = "Block"
    priority                       = 10
    rate_limit_duration_in_minutes = 1
    rate_limit_threshold           = var.waf_assets_rate_limit_threshold
    match_condition {
      match_variable = "RequestUri"
      operator       = "Contains"
      match_values   = ["/assets/", "/theme-init.js", "/favicon.svg"]
    }
  }
}

# A disabled global rule: fails.
resource "azurerm_cdn_frontdoor_firewall_policy" "global_disabled" {
  name                       = "wafglobaldisabled"
  resource_group_name        = "rg"
  sku_name                   = "Premium_AzureFrontDoor"
  mode                       = "Prevention"
  request_body_check_enabled = true

  custom_rule {
    name                           = "global"
    type                           = "RateLimitRule"
    action                         = "Block"
    enabled                        = false
    priority                       = 20
    rate_limit_duration_in_minutes = 1
    rate_limit_threshold           = var.waf_global_rate_limit_threshold
    match_condition {
      match_variable = "SocketAddr"
      operator       = "Any"
      match_values   = []
    }
  }

  custom_rule {
    name                           = "assets"
    type                           = "RateLimitRule"
    action                         = "Block"
    priority                       = 10
    rate_limit_duration_in_minutes = 1
    rate_limit_threshold           = var.waf_assets_rate_limit_threshold
    match_condition {
      match_variable = "RequestUri"
      operator       = "Contains"
      match_values   = ["/assets/", "/theme-init.js", "/favicon.svg"]
    }
  }
}

# The assets rule without the root build files: fails.
resource "azurerm_cdn_frontdoor_firewall_policy" "assets_without_root_files" {
  name                       = "wafassetsnorootfiles"
  resource_group_name        = "rg"
  sku_name                   = "Premium_AzureFrontDoor"
  mode                       = "Prevention"
  request_body_check_enabled = true

  custom_rule {
    name                           = "global"
    type                           = "RateLimitRule"
    action                         = "Block"
    priority                       = 20
    rate_limit_duration_in_minutes = 1
    rate_limit_threshold           = var.waf_global_rate_limit_threshold
    match_condition {
      match_variable = "SocketAddr"
      operator       = "Any"
      match_values   = []
    }
  }

  custom_rule {
    name                           = "assets"
    type                           = "RateLimitRule"
    action                         = "Block"
    priority                       = 10
    rate_limit_duration_in_minutes = 1
    rate_limit_threshold           = var.waf_assets_rate_limit_threshold
    match_condition {
      match_variable = "RequestUri"
      operator       = "Contains"
      match_values   = ["/assets/"]
    }
  }
}

# The assets rule without the favicon: fails.
resource "azurerm_cdn_frontdoor_firewall_policy" "assets_without_favicon" {
  name                       = "wafassetsnofavicon"
  resource_group_name        = "rg"
  sku_name                   = "Premium_AzureFrontDoor"
  mode                       = "Prevention"
  request_body_check_enabled = true

  custom_rule {
    name                           = "global"
    type                           = "RateLimitRule"
    action                         = "Block"
    priority                       = 20
    rate_limit_duration_in_minutes = 1
    rate_limit_threshold           = var.waf_global_rate_limit_threshold
    match_condition {
      match_variable = "SocketAddr"
      operator       = "Any"
      match_values   = []
    }
  }

  custom_rule {
    name                           = "assets"
    type                           = "RateLimitRule"
    action                         = "Block"
    priority                       = 10
    rate_limit_duration_in_minutes = 1
    rate_limit_threshold           = var.waf_assets_rate_limit_threshold
    match_condition {
      match_variable = "RequestUri"
      operator       = "Contains"
      match_values   = ["/assets/", "/theme-init.js"]
    }
  }
}

# The assets rule also matching "/", which would put every path under the
# stricter limit: fails.
resource "azurerm_cdn_frontdoor_firewall_policy" "assets_extra_value" {
  name                       = "wafassetsextravalue"
  resource_group_name        = "rg"
  sku_name                   = "Premium_AzureFrontDoor"
  mode                       = "Prevention"
  request_body_check_enabled = true

  custom_rule {
    name                           = "global"
    type                           = "RateLimitRule"
    action                         = "Block"
    priority                       = 20
    rate_limit_duration_in_minutes = 1
    rate_limit_threshold           = var.waf_global_rate_limit_threshold
    match_condition {
      match_variable = "SocketAddr"
      operator       = "Any"
      match_values   = []
    }
  }

  custom_rule {
    name                           = "assets"
    type                           = "RateLimitRule"
    action                         = "Block"
    priority                       = 10
    rate_limit_duration_in_minutes = 1
    rate_limit_threshold           = var.waf_assets_rate_limit_threshold
    match_condition {
      match_variable = "RequestUri"
      operator       = "Contains"
      match_values   = ["/assets/", "/theme-init.js", "/favicon.svg", "/"]
    }
  }
}

# The assets rule as a prefix match on RequestUri: fails.
resource "azurerm_cdn_frontdoor_firewall_policy" "assets_begins_with" {
  name                       = "wafassetsbeginswith"
  resource_group_name        = "rg"
  sku_name                   = "Premium_AzureFrontDoor"
  mode                       = "Prevention"
  request_body_check_enabled = true

  custom_rule {
    name                           = "global"
    type                           = "RateLimitRule"
    action                         = "Block"
    priority                       = 20
    rate_limit_duration_in_minutes = 1
    rate_limit_threshold           = var.waf_global_rate_limit_threshold
    match_condition {
      match_variable = "SocketAddr"
      operator       = "Any"
      match_values   = []
    }
  }

  custom_rule {
    name                           = "assets"
    type                           = "RateLimitRule"
    action                         = "Block"
    priority                       = 10
    rate_limit_duration_in_minutes = 1
    rate_limit_threshold           = var.waf_assets_rate_limit_threshold
    match_condition {
      match_variable = "RequestUri"
      operator       = "BeginsWith"
      match_values   = ["/assets/", "/theme-init.js", "/favicon.svg"]
    }
  }
}

# The assets rule on the query string instead of the URI: fails.
resource "azurerm_cdn_frontdoor_firewall_policy" "assets_query_string" {
  name                       = "wafassetsquerystring"
  resource_group_name        = "rg"
  sku_name                   = "Premium_AzureFrontDoor"
  mode                       = "Prevention"
  request_body_check_enabled = true

  custom_rule {
    name                           = "global"
    type                           = "RateLimitRule"
    action                         = "Block"
    priority                       = 20
    rate_limit_duration_in_minutes = 1
    rate_limit_threshold           = var.waf_global_rate_limit_threshold
    match_condition {
      match_variable = "SocketAddr"
      operator       = "Any"
      match_values   = []
    }
  }

  custom_rule {
    name                           = "assets"
    type                           = "RateLimitRule"
    action                         = "Block"
    priority                       = 10
    rate_limit_duration_in_minutes = 1
    rate_limit_threshold           = var.waf_assets_rate_limit_threshold
    match_condition {
      match_variable = "QueryString"
      operator       = "Contains"
      match_values   = ["/assets/", "/theme-init.js", "/favicon.svg"]
    }
  }
}

# The assets rule negated, so it limits everything but the assets: fails.
resource "azurerm_cdn_frontdoor_firewall_policy" "assets_negated" {
  name                       = "wafassetsnegated"
  resource_group_name        = "rg"
  sku_name                   = "Premium_AzureFrontDoor"
  mode                       = "Prevention"
  request_body_check_enabled = true

  custom_rule {
    name                           = "global"
    type                           = "RateLimitRule"
    action                         = "Block"
    priority                       = 20
    rate_limit_duration_in_minutes = 1
    rate_limit_threshold           = var.waf_global_rate_limit_threshold
    match_condition {
      match_variable = "SocketAddr"
      operator       = "Any"
      match_values   = []
    }
  }

  custom_rule {
    name                           = "assets"
    type                           = "RateLimitRule"
    action                         = "Block"
    priority                       = 10
    rate_limit_duration_in_minutes = 1
    rate_limit_threshold           = var.waf_assets_rate_limit_threshold
    match_condition {
      match_variable     = "RequestUri"
      operator           = "Contains"
      negation_condition = true
      match_values       = ["/assets/", "/theme-init.js", "/favicon.svg"]
    }
  }
}

# A disabled assets rule: fails.
resource "azurerm_cdn_frontdoor_firewall_policy" "assets_disabled" {
  name                       = "wafassetsdisabled"
  resource_group_name        = "rg"
  sku_name                   = "Premium_AzureFrontDoor"
  mode                       = "Prevention"
  request_body_check_enabled = true

  custom_rule {
    name                           = "global"
    type                           = "RateLimitRule"
    action                         = "Block"
    priority                       = 20
    rate_limit_duration_in_minutes = 1
    rate_limit_threshold           = var.waf_global_rate_limit_threshold
    match_condition {
      match_variable = "SocketAddr"
      operator       = "Any"
      match_values   = []
    }
  }

  custom_rule {
    name                           = "assets"
    type                           = "RateLimitRule"
    action                         = "Block"
    enabled                        = false
    priority                       = 10
    rate_limit_duration_in_minutes = 1
    rate_limit_threshold           = var.waf_assets_rate_limit_threshold
    match_condition {
      match_variable = "RequestUri"
      operator       = "Contains"
      match_values   = ["/assets/", "/theme-init.js", "/favicon.svg"]
    }
  }
}
