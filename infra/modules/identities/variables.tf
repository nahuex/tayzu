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
  description = "Principal id of the pipeline's federated release identity, created in the bootstrap: the one principal with AcrPush on the registry (design D5; Q46, Q75, Q76)."
  type        = string
}

variable "maintenance_identity_principal_id" {
  description = "Principal id of the maintenance workflow's federated identity, created in the bootstrap: the principal of the job-start role (design D5, C4 item 4; Q75, Q76)."
  type        = string
}
