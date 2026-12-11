# What the edge module needs to reach the API app through Private Link
# (design D3, Q25).

output "environment_id" {
  description = "The Container Apps environment, the target of Front Door's Private Link origin (design D3, Q25)."
  value       = azurerm_container_app_environment.this.id
}

output "environment_default_domain" {
  description = "The environment's default domain; an app's ingress host name is `<app name>.<default domain>` (design D3, N7)."
  value       = azurerm_container_app_environment.this.default_domain
}
