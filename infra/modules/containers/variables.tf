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
