variable "location" {
  description = "The environment's one region, the root's var.region (design D1; policy TAYZU_NET_006)."
  type        = string
}

variable "resource_group_name" {
  description = "The environment's resource group, created by the bootstrap (Q69)."
  type        = string
}

variable "resource_group_id" {
  description = "The id of the environment's resource group, the parent of the azapi relay and storage account (design D17; Q69, Q81, Q82)."
  type        = string
}

variable "relay_namespace_name" {
  description = "The Cloud Shell relay namespace's name: globally unique, 6 to 50 letters, digits and hyphens, tayzu-<environment>-shell-relay from the root (design D17, Q82)."
  type        = string
}

variable "storage_account_name" {
  description = "The Cloud Shell storage account's name: globally unique, 3 to 24 lowercase letters and digits, tayzu<environment>shell from the root (design D17, Q78)."
  type        = string
}

variable "cloud_shell_subnet_id" {
  description = "The network module's Cloud Shell container subnet, 10.20.4.0/24, delegated to container instances (design D17, Q70; policy TAYZU_OPS_001)."
  type        = string
}

variable "private_endpoint_subnet_id" {
  description = "The network module's private-endpoint subnet, 10.20.3.0/24, of the relay's and the storage account's endpoints (design D4, D17, Q70; policy TAYZU_OPS_002)."
  type        = string
}

variable "virtual_network_id" {
  description = "The network module's VNET: the private DNS zones link to it and the Azure Container Instance service principal holds Network Contributor on it (design D17, Q79; policies TAYZU_NET_005, TAYZU_OPS_003)."
  type        = string
}

variable "operator_group_object_id" {
  description = "Object id of the PIM operator group, the only group granted Cloud Shell (design D17; Q72, Q80; policy TAYZU_OPS_003)."
  type        = string
}

variable "container_instance_principal_object_id" {
  description = "Object id of the tenant's Azure Container Instance service principal, which runs Cloud Shell's containers in the VNET (design D17, Q79; policy TAYZU_OPS_003)."
  type        = string
}
