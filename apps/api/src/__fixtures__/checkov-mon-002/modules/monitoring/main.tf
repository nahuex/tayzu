# A `monitoring` module for the TAYZU_MON_002 self-test, as
# infra/modules/monitoring declares the environment's workspace and its
# Application Insights component. Never applied, never part of infra/.

variable "location" {
  type = string
}

# 365 days, local authentication off, in a module: passes.
resource "azurerm_log_analytics_workspace" "this" {
  name                         = "tayzu-fixture-module-log"
  location                     = var.location
  resource_group_name          = "rg"
  retention_in_days            = 365
  local_authentication_enabled = false
}

# A workspace-based component with local authentication off, in a module:
# passes.
resource "azapi_resource" "application_insights" {
  type      = "Microsoft.Insights/components@2020-02-02"
  name      = "tayzu-fixture-module-appi"
  parent_id = "/subscriptions/00000000-0000-0000-0000-000000000000/resourceGroups/rg"
  location  = var.location
  body = {
    kind = "web"
    properties = {
      Application_Type    = "web"
      WorkspaceResourceId = azurerm_log_analytics_workspace.this.id
      DisableLocalAuth    = true
    }
  }
}
