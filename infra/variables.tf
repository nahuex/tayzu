variable "state_encryption_vault_uri" {
  description = "URI of the bootstrap key vault that holds the state-encryption key (design D2)."
  type        = string
}

variable "state_encryption_key_name" {
  description = "Name of the environment's own RSA state-encryption key in the bootstrap key vault (design D2, Q41)."
  type        = string
}
