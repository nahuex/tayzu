variable "location" {
  description = "The environment's one region, the root's var.region (design D1; policy TAYZU_NET_006)."
  type        = string
}

variable "resource_group_name" {
  description = "The environment's resource group, created by the bootstrap (Q69)."
  type        = string
}

variable "infrastructure_subnet_id" {
  description = "The Container Apps infrastructure subnet of the network module (design D3, Q70)."
  type        = string
}

variable "workload_secrets_ready" {
  description = "Creates the apps once their secret values are set; false on the first apply (design D5, N10)."
  type        = bool
}

variable "api_image" {
  description = "The image the API app's first revision starts from; the release replaces it by digest (design D6, D9). Wired to the registry by task 6.4."
  type        = string
  default     = null
}

variable "environment" {
  description = "The environment's name, sandbox or production: OTEL_RESOURCE_ATTRIBUTES' deployment.environment.name (design D6)."
  type        = string
}

variable "workload_identities" {
  description = "Each workload's user-assigned identity from the identities module, keyed by workload: id and client_id (design D5)."
  type = map(object({
    id        = string
    client_id = string
  }))
}

variable "registry_login_server" {
  description = "The registry the workloads pull from with their identities (design D5, Q39)."
  type        = string
}

variable "vault_uri" {
  description = "The Key Vault's URI, https://<vault name>.vault.azure.net/, the base of every versionless secret reference (design D4)."
  type        = string
}

variable "job_image" {
  description = "The application image the jobs' first definitions start from; the release replaces it by digest (design D6, D7, D9)."
  type        = string
  default     = null
}

variable "acs_endpoint" {
  description = "The ACS resource's endpoint, ACS_ENDPOINT of the jobs that send email (design D6). Wired by the email task (7.3); while null, such a job fails its precondition."
  type        = string
  default     = null
}

variable "email_sender_address" {
  description = "The ACS sender address, EMAIL_SENDER_ADDRESS of the jobs that send email (design D6). Wired by the email task (7.3); while null, such a job fails its precondition."
  type        = string
  default     = null
}
