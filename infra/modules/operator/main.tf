# The `operator` module of design D1 (046): the operator path of design D17
# (Q47, Q78 to Q82), Azure Cloud Shell with VNET isolation. It holds the
# network profile on the Cloud Shell subnet, the relay namespace and the
# storage account with their private endpoints and private DNS zones, and
# every role assignment on them. They are in one module because Checkov makes
# no connection across modules (policies TAYZU_OPS_001 to TAYZU_OPS_003 and
# TAYZU_NET_005). The subnets and the VNET come from the network module's
# outputs, the two principals from required, uncommitted root variables
# (Q72, Q79). Every invariant-bearing argument is a literal or a plain
# variable, so that the static checks see it (design D2).

# The container network profile Cloud Shell's containers join, on the Cloud
# Shell subnet only (design D17, Q70; policy TAYZU_OPS_001).
resource "azurerm_network_profile" "cloud_shell" {
  name                = "tayzu-cloud-shell-np"
  location            = var.location
  resource_group_name = var.resource_group_name

  container_network_interface {
    name = "cloud-shell"

    ip_configuration {
      name      = "cloud-shell"
      subnet_id = var.cloud_shell_subnet_id
    }
  }
}

# ---- The relay, its private DNS zone and its private endpoint ----

# Declared through azapi with no response_export_values, so the namespace's
# keys and connection strings never reach the state (Q82); the secrets check
# refuses azurerm_relay_namespace. Standard, which private endpoints need
# (design D17; policy TAYZU_OPS_002).
resource "azapi_resource" "relay" {
  type      = "Microsoft.Relay/namespaces@2024-01-01"
  name      = var.relay_namespace_name
  parent_id = var.resource_group_id
  location  = var.location

  body = {
    sku = {
      name = "Standard"
      tier = "Standard"
    }
  }
}

# The zone of the relay endpoint's A record (design D17; policy TAYZU_NET_005).
resource "azurerm_private_dns_zone" "relay" {
  name                = "privatelink.servicebus.windows.net"
  resource_group_name = var.resource_group_name
}

resource "azurerm_private_dns_zone_virtual_network_link" "relay" {
  name                 = "relay"
  private_dns_zone_id  = azurerm_private_dns_zone.relay.id
  virtual_network_id   = var.virtual_network_id
  registration_enabled = false
}

# The relay's private endpoint in the private-endpoint subnet (design D17,
# Q70; policy TAYZU_OPS_002).
resource "azurerm_private_endpoint" "relay" {
  name                = "tayzu-cloud-shell-relay-pe"
  location            = var.location
  resource_group_name = var.resource_group_name
  subnet_id           = var.private_endpoint_subnet_id

  private_service_connection {
    name                           = "relay"
    private_connection_resource_id = azapi_resource.relay.id
    subresource_names              = ["namespace"]
    is_manual_connection           = false
  }

  private_dns_zone_group {
    name                 = "relay"
    private_dns_zone_ids = [azurerm_private_dns_zone.relay.id]
  }
}

# ---- The storage account, its file share, its private DNS zone and its
# private endpoint ----

# Declared through azapi with no response_export_values, so the account keys,
# which open the share, never reach the state (Q81); the secrets check refuses
# azurerm_storage_account. Public network access disabled, default-deny
# network rules with no bypass, HTTPS only, TLS 1.2 and ZRS; shared key stays
# on because Cloud Shell mounts the share with the account key (design D17,
# Q78; policy TAYZU_OPS_002).
resource "azapi_resource" "storage" {
  type      = "Microsoft.Storage/storageAccounts@2025-06-01"
  name      = var.storage_account_name
  parent_id = var.resource_group_id
  location  = var.location

  body = {
    kind = "StorageV2"
    sku = {
      name = "Standard_ZRS"
    }
    properties = {
      publicNetworkAccess      = "Disabled"
      supportsHttpsTrafficOnly = true
      minimumTlsVersion        = "TLS1_2"
      allowBlobPublicAccess    = false
      allowSharedKeyAccess     = true
      networkAcls = {
        defaultAction = "Deny"
        bypass        = "None"
      }
    }
  }
}

# File-share soft delete (design D17, Q78; policy TAYZU_OPS_002).
resource "azapi_resource" "file_service" {
  type      = "Microsoft.Storage/storageAccounts/fileServices@2025-06-01"
  name      = "default"
  parent_id = azapi_resource.storage.id

  body = {
    properties = {
      shareDeleteRetentionPolicy = {
        enabled = true
        days    = 7
      }
    }
  }
}

# The operators' Cloud Shell share; 6 GiB is the size Cloud Shell creates.
resource "azapi_resource" "share" {
  type      = "Microsoft.Storage/storageAccounts/fileServices/shares@2025-06-01"
  name      = "cloud-shell"
  parent_id = azapi_resource.file_service.id

  body = {
    properties = {
      shareQuota = 6
    }
  }
}

# The zone of the storage endpoint's A record (design D17, Q78; policy
# TAYZU_NET_005).
resource "azurerm_private_dns_zone" "file" {
  name                = "privatelink.file.core.windows.net"
  resource_group_name = var.resource_group_name
}

resource "azurerm_private_dns_zone_virtual_network_link" "file" {
  name                 = "file"
  private_dns_zone_id  = azurerm_private_dns_zone.file.id
  virtual_network_id   = var.virtual_network_id
  registration_enabled = false
}

# The storage account's private endpoint for `file`, in the private-endpoint
# subnet (design D17, Q70, Q78; policy TAYZU_OPS_002).
resource "azurerm_private_endpoint" "storage" {
  name                = "tayzu-cloud-shell-storage-pe"
  location            = var.location
  resource_group_name = var.resource_group_name
  subnet_id           = var.private_endpoint_subnet_id

  private_service_connection {
    name                           = "file"
    private_connection_resource_id = azapi_resource.storage.id
    subresource_names              = ["file"]
    is_manual_connection           = false
  }

  private_dns_zone_group {
    name                 = "file"
    private_dns_zone_ids = [azurerm_private_dns_zone.file.id]
  }
}

# ---- D17's six role assignments, and no other (Q79, Q80; policy
# TAYZU_OPS_003) ----

# The operator group: Reader on the network profile and on the relay, and the
# key operator role on the storage account, since the mount needs the key
# (Q80).
resource "azurerm_role_assignment" "operator_network_profile_reader" {
  scope                = azurerm_network_profile.cloud_shell.id
  role_definition_name = "Reader"
  principal_id         = var.operator_group_object_id
  principal_type       = "Group"
}

resource "azurerm_role_assignment" "operator_relay_reader" {
  scope                = azapi_resource.relay.id
  role_definition_name = "Reader"
  principal_id         = var.operator_group_object_id
  principal_type       = "Group"
}

resource "azurerm_role_assignment" "operator_storage_key_operator" {
  scope                = azapi_resource.storage.id
  role_definition_name = "Storage Account Key Operator Service Role"
  principal_id         = var.operator_group_object_id
  principal_type       = "Group"
}

# The tenant's Azure Container Instance service principal, which runs Cloud
# Shell's containers: Network Contributor on the VNET and on the network
# profile, and Contributor on the relay (Q79).
resource "azurerm_role_assignment" "container_instance_vnet_network_contributor" {
  scope                = var.virtual_network_id
  role_definition_name = "Network Contributor"
  principal_id         = var.container_instance_principal_object_id
  principal_type       = "ServicePrincipal"
}

resource "azurerm_role_assignment" "container_instance_network_profile_network_contributor" {
  scope                = azurerm_network_profile.cloud_shell.id
  role_definition_name = "Network Contributor"
  principal_id         = var.container_instance_principal_object_id
  principal_type       = "ServicePrincipal"
}

resource "azurerm_role_assignment" "container_instance_relay_contributor" {
  scope                = azapi_resource.relay.id
  role_definition_name = "Contributor"
  principal_id         = var.container_instance_principal_object_id
  principal_type       = "ServicePrincipal"
}
