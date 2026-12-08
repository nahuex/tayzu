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
