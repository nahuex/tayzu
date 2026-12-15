variable "location" {
  description = "The environment's one region, the root's var.region, where the Private Link connection to the environment is made (design D1, D3; policy TAYZU_EDGE_002)."
  type        = string
}

variable "resource_group_name" {
  description = "The environment's resource group, created by the bootstrap (Q69)."
  type        = string
}

variable "environment_id" {
  description = "The internal Container Apps environment, the target of the Private Link origin (design D3, Q25)."
  type        = string
}

variable "environment_default_domain" {
  description = "The environment's default domain, under which the API app's ingress host name is `tayzu-api.<default domain>` (design D3, N7; Q70)."
  type        = string
}

variable "public_host_name" {
  description = "The custom domain on the Visma-owned subdomain, also the name of the Azure DNS zone the human delegates in 049 (design D1, D3)."
  type        = string
}

variable "global_rate_limit_threshold" {
  description = "Requests per minute per address that the global rate-limit rule allows (design D3, Q34)."
  type        = number
}

variable "assets_rate_limit_threshold" {
  description = "Requests per minute per address that the rate-limit rule of the hashed assets and root build files allows (design D3, Q34)."
  type        = number
}

variable "log_analytics_workspace_id" {
  description = "The environment's Log Analytics workspace, built by the root from local.workspace_name, where Front Door's diagnostic setting sends its access, health-probe and WAF logs (design D10; Q45, Q56; policy TAYZU_MON_003)."
  type        = string
}
