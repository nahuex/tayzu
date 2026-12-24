variable "location" {
  description = "The environment's one region, the root's var.region (design D1; policy TAYZU_NET_006)."
  type        = string
}

variable "resource_group_name" {
  description = "The environment's resource group, created by the bootstrap (Q69)."
  type        = string
}

variable "registry_name" {
  description = "The registry's name: globally unique, 5 to 50 lowercase letters and digits, tayzu<environment>acr from the root (design D5, Q39)."
  type        = string
}

variable "release_identity_principal_id" {
  description = "Principal id of the pipeline's federated release identity, created in the bootstrap: the one principal with AcrPush on the registry, its only role in this module; its release and migration starter roles are the containers module's (design D5, D9; Q46, Q75, Q76, Q91)."
  type        = string
}

variable "maintenance_identity_principal_id" {
  description = "Principal id of the maintenance workflow's federated identity, created in the bootstrap. This module gives it no role: its only role, the job start at the three maintenance jobs, is the containers module's (design D5, C4 item 4; Q75, Q76)."
  type        = string
}

variable "workload_secrets_ready" {
  description = "Creates the workloads' secret-scoped vault reads once the secret values are set; false on the first apply (design D5, N10)."
  type        = bool
}

variable "key_vault_id" {
  description = "The environment's Key Vault's resource id, the scope under which each secret read names one secret (design D4, D5; policy TAYZU_ID_002)."
  type        = string
}

variable "application_insights_id" {
  description = "The environment's Application Insights component's resource id, the only scope of the collector's Monitoring Metrics Publisher assignment (design D5, Q65)."
  type        = string
}

variable "github_app_enabled" {
  description = "The environment has the GitHub App: the integrations worker reads its secrets, and the API the App's (`004` design D2, D11)."
  type        = bool
}
