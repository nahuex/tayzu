variable "state_encryption_vault_uri" {
  description = "URI of the bootstrap key vault that holds the state-encryption key (design D2)."
  type        = string
}

variable "state_encryption_key_name" {
  description = "Name of the environment's own RSA state-encryption key in the bootstrap key vault (design D2, Q41)."
  type        = string
}

variable "environment" {
  description = "Name of the environment this root is applied to, one variables file each (design D1, Q2)."
  type        = string

  validation {
    condition     = contains(["sandbox", "production"], var.environment)
    error_message = "The environment must be sandbox or production (design D1, Q2)."
  }
}

variable "region" {
  description = "The one Azure region of every resource of the environment (design D1, Q3, Q53)."
  type        = string

  validation {
    condition     = contains(["northeurope"], var.region)
    error_message = "The region must be one of the allowed regions: northeurope (design D1, Q53)."
  }
}

variable "workload_secrets_ready" {
  description = "Creates the secret-scoped vault assignments, apps and jobs once the secret values are set; false on the first apply (design D5, N10)."
  type        = bool
  default     = false
}

variable "activity_log_export_enabled" {
  description = "Exports the subscription Activity Log to the environment's workspace (design D10, Q35, Q45)."
  type        = bool
  default     = true
}

variable "public_host_name" {
  description = "The API's public host name, a Visma-owned subdomain: the Front Door custom domain and the name of its Azure DNS zone, which the human delegates in 049 (design D1, D3). Never committed: supplied in 049 as TF_VAR_public_host_name."
  type        = string

  validation {
    condition     = can(regex("^([a-z0-9]([a-z0-9-]{0,61}[a-z0-9])?[.])+[a-z]{2,63}$", var.public_host_name))
    error_message = "The public host name must be a lowercase DNS name with at least two labels (design D3)."
  }
}

variable "waf_global_rate_limit_threshold" {
  description = "Requests per minute per address that the WAF's global rate-limit rule allows (design D3, Q34); tuned in 049 under load."
  type        = number

  validation {
    condition     = var.waf_global_rate_limit_threshold > 0 && floor(var.waf_global_rate_limit_threshold) == var.waf_global_rate_limit_threshold
    error_message = "The global rate-limit threshold must be a positive whole number of requests per minute (design D3, Q34)."
  }
}

variable "waf_assets_rate_limit_threshold" {
  description = "Requests per minute per address that the WAF's rate-limit rule of the hashed assets and root build files allows, stricter than the global rule (design D3, Q34); tuned in 049 under load."
  type        = number

  validation {
    condition     = var.waf_assets_rate_limit_threshold > 0 && floor(var.waf_assets_rate_limit_threshold) == var.waf_assets_rate_limit_threshold
    error_message = "The assets rate-limit threshold must be a positive whole number of requests per minute (design D3, Q34)."
  }

  validation {
    condition     = var.waf_assets_rate_limit_threshold < var.waf_global_rate_limit_threshold
    error_message = "The assets rate-limit threshold must be lower than the global one (design D3, Q34)."
  }
}
