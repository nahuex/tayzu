# What the containers module needs to run each workload under its own
# identity and pull from the registry (design D5, D6).

output "workload_identities" {
  description = "Each workload's user-assigned identity, keyed by workload: its resource id, its client id (design D5; AZURE_CLIENT_ID, 048 D13) and its principal id, which the email module assigns the Tayzu ACS Email Sender role to (design D5) and the monitoring module the Tayzu Orphan Marker Reader role (design D19, Q101)."
  value = {
    for workload, identity in azurerm_user_assigned_identity.workload : workload => {
      id           = identity.id
      client_id    = identity.client_id
      principal_id = identity.principal_id
    }
  }
}

output "registry_login_server" {
  description = "The registry the workloads pull from with their identities (design D5, Q39)."
  value       = azurerm_container_registry.this.login_server
}
