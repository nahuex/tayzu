# The environment and the API app of the TAYZU_EDGE_002 self-test root, in a
# module as in infra/modules/containers, so that the origin's references
# cross a module output. Never applied.

resource "azurerm_container_app_environment" "this" {
  name                = "tayzu-environment"
  location            = "northeurope"
  resource_group_name = "rg"
}

output "environment_id" {
  value = azurerm_container_app_environment.this.id
}

output "api_host_name" {
  value = "tayzu-api.${azurerm_container_app_environment.this.default_domain}"
}
