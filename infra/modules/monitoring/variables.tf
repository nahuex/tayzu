variable "location" {
  description = "The environment's one region, the root's var.region (design D1; policy TAYZU_NET_006)."
  type        = string
}

variable "resource_group_name" {
  description = "The environment's resource group, created by the bootstrap (Q69), which holds the Log Analytics workspace."
  type        = string
}

variable "resource_group_id" {
  description = "The id of the environment's resource group, the parent of the azapi Application Insights component (design D8; Q41, Q69)."
  type        = string
}

variable "workspace_name" {
  description = "The Log Analytics workspace's name, tayzu-<environment>-log from the root (design D10)."
  type        = string
}

variable "application_insights_name" {
  description = "The Application Insights component's name, the root's local.application_insights_name (tayzu-<environment>-appi), from which the identities module also builds the component's id (design D5, D8; Q65)."
  type        = string
}

variable "environment" {
  description = "The environment's name, sandbox or production: the role definition id's derivation (design D1, Q93)."
  type        = string
}

variable "orphan_check_principal_id" {
  description = "The principal id of the orphan-marker check job's identity, the one holder of the Tayzu Orphan Marker Reader role (design D19; Q96, Q101)."
  type        = string
}

variable "workload_secrets_ready" {
  description = "Creates the Tayzu Orphan Marker Reader role's assignment with the orphan-marker check job, once the secret values are set; false on the first apply (design D5, D19, N10)."
  type        = bool
}
