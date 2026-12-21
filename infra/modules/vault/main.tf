# The `vault` module of design D1 (046): the environment's Key Vault, its
# private endpoint and the private DNS zone of the endpoint, linked to the
# VNET (design D4; Q8). The four are in one module because Checkov makes no
# connection across modules (policy TAYZU_NET_005); the vault's diagnostic
# setting is here too, for the same reason (design D10; policy
# TAYZU_MON_003). Every invariant-bearing argument is a literal or a plain
# variable, so that the static checks see it (design D2). No secret is
# created here: the secrets' values are set out of band in `049` (design D4).

data "azurerm_client_config" "current" {}

resource "azurerm_key_vault" "this" {
  name                = var.vault_name
  location            = var.location
  resource_group_name = var.resource_group_name
  tenant_id           = data.azurerm_client_config.current.tenant_id
  sku_name            = "standard"

  # RBAC authorization, purge protection and 90-day soft delete (design D4;
  # policy TAYZU_KV_001). The retention cannot be changed after creation.
  rbac_authorization_enabled = true
  purge_protection_enabled   = true
  soft_delete_retention_days = 90

  # Private only, reached through the private endpoint below (design D4, Q8;
  # policy TAYZU_NET_001). The ACLs deny the public endpoint too, with no
  # trusted-service bypass, which no service of the design needs (built-in
  # check CKV_AZURE_109).
  public_network_access_enabled = false
  network_acls {
    default_action = "Deny"
    bypass         = "None"
  }
}

# The vault's audit log to the environment's workspace, in its
# resource-specific table AZKVAuditLogs, kept at 365/730 days (design D10;
# Q45, Q56; policy TAYZU_MON_003).
resource "azurerm_monitor_diagnostic_setting" "vault" {
  name                           = "tayzu-logs"
  target_resource_id             = azurerm_key_vault.this.id
  log_analytics_workspace_id     = var.log_analytics_workspace_id
  log_analytics_destination_type = "Dedicated"

  enabled_log {
    category = "AuditEvent"
  }
}

# The zone of the endpoint's A record (design D4; policy TAYZU_NET_005).
resource "azurerm_private_dns_zone" "vault" {
  name                = "privatelink.vaultcore.azure.net"
  resource_group_name = var.resource_group_name
}

resource "azurerm_private_dns_zone_virtual_network_link" "vault" {
  name                 = "vault"
  private_dns_zone_id  = azurerm_private_dns_zone.vault.id
  virtual_network_id   = var.virtual_network_id
  registration_enabled = false
}

# The vault's private endpoint in the private-endpoint subnet (design D4, Q70;
# policy TAYZU_NET_005).
resource "azurerm_private_endpoint" "vault" {
  name                = "${var.vault_name}-pe"
  location            = var.location
  resource_group_name = var.resource_group_name
  subnet_id           = var.private_endpoint_subnet_id

  private_service_connection {
    name                           = "vault"
    private_connection_resource_id = azurerm_key_vault.this.id
    subresource_names              = ["vault"]
    is_manual_connection           = false
  }

  private_dns_zone_group {
    name                 = "vault"
    private_dns_zone_ids = [azurerm_private_dns_zone.vault.id]
  }
}
