variable "location" {
  description = "The environment's one region, the root's var.region (design D1; policy TAYZU_NET_006)."
  type        = string
}

variable "resource_group_name" {
  description = "The environment's resource group, created by the bootstrap (Q69)."
  type        = string
}

variable "vault_name" {
  description = "The vault's name: globally unique, 3 to 24 letters, digits and hyphens (design D4)."
  type        = string
}

variable "private_endpoint_subnet_id" {
  description = "The network module's private-endpoint subnet, 10.20.3.0/24 (design D4, Q70; policy TAYZU_NET_005)."
  type        = string
}

variable "virtual_network_id" {
  description = "The network module's VNET, which the vault's private DNS zone links to (design D4; policy TAYZU_NET_005)."
  type        = string
}

variable "log_analytics_workspace_id" {
  description = "The environment's Log Analytics workspace, built by the root from local.workspace_name, where the vault's diagnostic setting sends its audit log (design D10; Q45; policy TAYZU_MON_003)."
  type        = string
}
