variable "location" {
  description = "The environment's one region, the root's var.region (design D1; policy TAYZU_NET_006)."
  type        = string
}

variable "resource_group_name" {
  description = "The environment's resource group, created by the bootstrap (Q69)."
  type        = string
}

variable "server_name" {
  description = "The server's name, globally unique, also the first label of its private DNS zone (design D4)."
  type        = string
}

variable "sku_name" {
  description = "The server's General Purpose SKU (design D4, Q7; task 1.2; policy TAYZU_DB_001)."
  type        = string
  default     = "GP_Standard_D2ds_v5"
}

variable "delegated_subnet_id" {
  description = "The network module's subnet delegated to Microsoft.DBforPostgreSQL/flexibleServers (design D4, Q70)."
  type        = string
}

variable "virtual_network_id" {
  description = "The network module's VNET, which the server's private DNS zone links to (design D4; policy TAYZU_NET_005)."
  type        = string
}

variable "high_availability_enabled" {
  description = "Same-zone high availability, on in production only (design D4, Q7, Q53)."
  type        = bool
}

variable "operator_group_object_id" {
  description = "Object id of the PIM operator group, the server's Entra administrator (design D4, Q72)."
  type        = string
}

variable "administrator_password" {
  description = "The server administrator's password, sent through the write-only argument and never stored in the state (design D2, Q41)."
  type        = string
  ephemeral   = true
  sensitive   = true
}

variable "log_analytics_workspace_id" {
  description = "The environment's Log Analytics workspace, built by the root from local.workspace_name, where the server's diagnostic setting sends its server logs, connections and disconnections included (design D4, D10; Q45; policy TAYZU_MON_003)."
  type        = string
}
