# The WAF policy of the TAYZU_EDGE_004 self-test root, in a module fed the
# root's threshold variables, as infra/ is expected to wire them (design D1:
# environment differences are variables only). Never applied.

variable "global_rate_limit_threshold" {
  type = number
}

variable "assets_rate_limit_threshold" {
  type = number
}

resource "azurerm_cdn_frontdoor_firewall_policy" "this" {
  name                       = "wafmodule"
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
    rate_limit_threshold           = var.assets_rate_limit_threshold
    match_condition {
      match_variable = "RequestUri"
      operator       = "Contains"
      match_values   = ["/assets/", "/theme-init.js", "/favicon.svg"]
    }
  }

  custom_rule {
    name                           = "global"
    type                           = "RateLimitRule"
    action                         = "Block"
    priority                       = 20
    rate_limit_duration_in_minutes = 1
    rate_limit_threshold           = var.global_rate_limit_threshold
    match_condition {
      match_variable = "SocketAddr"
      operator       = "Any"
      match_values   = []
    }
  }
}
