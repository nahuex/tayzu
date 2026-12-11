# A compliant `operator` module for the TAYZU_OPS_00* self-tests, in the
# layout infra/modules/operator must follow because Checkov makes no
# connection across modules (046 design D17; Q47, Q78 to Q82): the Cloud
# Shell network profile, the azapi relay with its private endpoint and zone, the
# azapi storage account with its file service, share, private endpoint and
# zone, and every role assignment on them. The subnets and the VNET come from
# inputs the root feeds with the network module's outputs, the principals
# from the root variables. Read by apps/api/src/infra-operator.test.ts only;
# never applied, never part of infra/.

variable "location" {
  type = string
}

variable "resource_group_name" {
  type = string
}

variable "resource_group_id" {
  type = string
}

variable "cloud_shell_subnet_id" {
  type = string
}

variable "private_endpoint_subnet_id" {
  type = string
}

variable "virtual_network_id" {
  type = string
}

variable "operator_group_object_id" {
  type = string
}

variable "container_instance_principal_object_id" {
  type = string
}

# The container network profile on the Cloud Shell subnet: passes
# TAYZU_OPS_001.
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

# ---- The relay, its zone and its private endpoint: pass TAYZU_OPS_002 ----

resource "azapi_resource" "relay" {
  type      = "Microsoft.Relay/namespaces@2024-01-01"
  name      = "tayzu-fixture-cloud-shell-relay"
  parent_id = var.resource_group_id
  location  = var.location

  body = {
    sku = {
      name = "Standard"
      tier = "Standard"
    }
  }
}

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

# ---- The storage account, its file service and share, its zone and its
# private endpoint: pass TAYZU_OPS_002 ----

resource "azapi_resource" "storage" {
  type      = "Microsoft.Storage/storageAccounts@2025-06-01"
  name      = "tayzufixtureshell"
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

# ---- D17's six role assignments: pass TAYZU_OPS_003 ----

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
