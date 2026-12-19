# The monitoring module's one output (design D19; Q96, Q101): the workspace's
# customer id, which the root hands the containers module for the
# orphan-marker check. No key-bearing attribute is ever an output (Q41).
output "workspace_customer_id" {
  description = "The Log Analytics workspace's customer id (its workspace_id, not its resource id), the orphan-marker check's ORPHAN_CHECK_WORKSPACE_ID (design D19; Q96, Q101)."
  value       = azurerm_log_analytics_workspace.this.workspace_id
}
