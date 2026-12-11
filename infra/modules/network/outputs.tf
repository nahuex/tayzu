# The subnet ids the other modules attach to, and the ranges the API's proxy
# trust admits, read from the VNET's inline subnet blocks by name.
locals {
  subnet_ids = { for subnet in azurerm_virtual_network.this.subnet : subnet.name => subnet.id }
  subnet_prefixes = {
    for subnet in azurerm_virtual_network.this.subnet : subnet.name => subnet.address_prefixes
  }
}

output "virtual_network_id" {
  description = "The VNET, which the private DNS zones of tasks 5.3 and 5.6 link to (design D4, D17)."
  value       = azurerm_virtual_network.this.id
}

output "container_apps_subnet_id" {
  description = "The Container Apps environment's infrastructure subnet (design D3)."
  value       = local.subnet_ids["container-apps"]
}

output "container_apps_subnet_cidr" {
  description = "The Container Apps infrastructure subnet's address range, comma-separated: the API's TRUST_PROXY_CIDRS (design D3, Q25)."
  value       = join(",", local.subnet_prefixes["container-apps"])
}

output "database_subnet_id" {
  description = "The delegated subnet of the PostgreSQL Flexible Server (design D4, task 5.1)."
  value       = local.subnet_ids["database"]
}

output "private_endpoints_subnet_id" {
  description = "The subnet of the private endpoints (design D4, D17; tasks 5.3 and 5.6)."
  value       = local.subnet_ids["private-endpoints"]
}

output "cloud_shell_subnet_id" {
  description = "Cloud Shell's container subnet, the operator path (design D17, task 5.6)."
  value       = local.subnet_ids["cloud-shell"]
}
