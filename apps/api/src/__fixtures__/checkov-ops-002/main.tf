# The self-test root of policy TAYZU_OPS_002 (046 task 5.6, design D17; Q47,
# Q78, Q81, Q82): Cloud Shell's azapi relay (Standard, no exported response) is reached through a private endpoint in the
# private-endpoint subnet, and its azapi storage account has public access
# off, HTTPS only, TLS 1.2, default-deny rules with no bypass, ZRS, shared key
# on, no exported response, a private endpoint for `file`, and a file service
# with share soft delete. Read by apps/api/src/infra-operator.test.ts only;
# never applied, never part of infra/.

variable "operator_group_object_id" {
  type = string
}

variable "container_instance_principal_object_id" {
  type = string
}

module "network" {
  source = "./modules/network"
}

# The layout of the real root: everything of the operator path in one module.
module "operator" {
  source                                 = "./modules/operator"
  location                               = "northeurope"
  resource_group_name                    = "rg"
  resource_group_id                      = "/subscriptions/0/resourceGroups/rg"
  cloud_shell_subnet_id                  = module.network.cloud_shell_subnet_id
  private_endpoint_subnet_id             = module.network.private_endpoints_subnet_id
  virtual_network_id                     = module.network.virtual_network_id
  operator_group_object_id               = var.operator_group_object_id
  container_instance_principal_object_id = var.container_instance_principal_object_id
}

resource "azurerm_private_dns_zone" "shared" {
  name                = "privatelink.servicebus.windows.net"
  resource_group_name = "rg"
}

resource "azurerm_key_vault" "other" {
  name                          = "tayzu-other-kv"
  location                      = "northeurope"
  resource_group_name           = "rg"
  tenant_id                     = "tenant"
  sku_name                      = "standard"
  rbac_authorization_enabled    = true
  public_network_access_enabled = false
}

# ---- Relays (azapi, Q82) and their private endpoints ----

# A Standard relay with a compliant endpoint: both pass.
resource "azapi_resource" "relay_root" {
  type      = "Microsoft.Relay/namespaces@2024-01-01"
  name      = "tayzu-relay-root"
  parent_id = "/subscriptions/0/resourceGroups/rg"
  location  = "northeurope"

  body = {
    sku = {
      name = "Standard"
      tier = "Standard"
    }
  }
}

# The relay's endpoint in the private-endpoint subnet, `namespace`, a zone
# group with a declared zone: passes.
resource "azurerm_private_endpoint" "relay_root" {
  name                = "relay-root"
  location            = "northeurope"
  resource_group_name = "rg"
  subnet_id           = module.network.private_endpoints_subnet_id

  private_service_connection {
    name                           = "connection"
    private_connection_resource_id = azapi_resource.relay_root.id
    subresource_names              = ["namespace"]
    is_manual_connection           = false
  }

  private_dns_zone_group {
    name                 = "zone"
    private_dns_zone_ids = [azurerm_private_dns_zone.shared.id]
  }
}

# No private endpoint: fails.
resource "azapi_resource" "relay_no_endpoint" {
  type      = "Microsoft.Relay/namespaces@2024-01-01"
  name      = "tayzu-relay-no-endpoint"
  parent_id = "/subscriptions/0/resourceGroups/rg"
  location  = "northeurope"

  body = {
    sku = {
      name = "Standard"
      tier = "Standard"
    }
  }
}

# A Basic relay, which cannot have a private endpoint: fails.
resource "azapi_resource" "relay_basic" {
  type      = "Microsoft.Relay/namespaces@2024-01-01"
  name      = "tayzu-relay-basic"
  parent_id = "/subscriptions/0/resourceGroups/rg"
  location  = "northeurope"

  body = {
    sku = {
      name = "Basic"
      tier = "Basic"
    }
  }
}

# A compliant endpoint of the Basic relay.
resource "azurerm_private_endpoint" "relay_basic" {
  name                = "relay-basic"
  location            = "northeurope"
  resource_group_name = "rg"
  subnet_id           = module.network.private_endpoints_subnet_id

  private_service_connection {
    name                           = "connection"
    private_connection_resource_id = azapi_resource.relay_basic.id
    subresource_names              = ["namespace"]
    is_manual_connection           = false
  }

  private_dns_zone_group {
    name                 = "zone"
    private_dns_zone_ids = [azurerm_private_dns_zone.shared.id]
  }
}

# The sku tier left out: fails.
resource "azapi_resource" "relay_tier_unset" {
  type      = "Microsoft.Relay/namespaces@2024-01-01"
  name      = "tayzu-relay-tier-unset"
  parent_id = "/subscriptions/0/resourceGroups/rg"
  location  = "northeurope"

  body = {
    sku = {
      name = "Standard"
    }
  }
}

# A compliant endpoint of the relay with no tier.
resource "azurerm_private_endpoint" "relay_tier_unset" {
  name                = "relay-tier-unset"
  location            = "northeurope"
  resource_group_name = "rg"
  subnet_id           = module.network.private_endpoints_subnet_id

  private_service_connection {
    name                           = "connection"
    private_connection_resource_id = azapi_resource.relay_tier_unset.id
    subresource_names              = ["namespace"]
    is_manual_connection           = false
  }

  private_dns_zone_group {
    name                 = "zone"
    private_dns_zone_ids = [azurerm_private_dns_zone.shared.id]
  }
}

# Exports the whole response, keys included in the state (Q82): fails.
resource "azapi_resource" "relay_exports_all" {
  type      = "Microsoft.Relay/namespaces@2024-01-01"
  name      = "tayzu-relay-exports-all"
  parent_id = "/subscriptions/0/resourceGroups/rg"
  location  = "northeurope"

  body = {
    sku = {
      name = "Standard"
      tier = "Standard"
    }
  }

  response_export_values = ["*"]
}

# A compliant endpoint of the exporting relay.
resource "azurerm_private_endpoint" "relay_exports_all" {
  name                = "relay-exports-all"
  location            = "northeurope"
  resource_group_name = "rg"
  subnet_id           = module.network.private_endpoints_subnet_id

  private_service_connection {
    name                           = "connection"
    private_connection_resource_id = azapi_resource.relay_exports_all.id
    subresource_names              = ["namespace"]
    is_manual_connection           = false
  }

  private_dns_zone_group {
    name                 = "zone"
    private_dns_zone_ids = [azurerm_private_dns_zone.shared.id]
  }
}

# Connected only to endpoints that fail: fails.
resource "azapi_resource" "relay_bad_endpoints" {
  type      = "Microsoft.Relay/namespaces@2024-01-01"
  name      = "tayzu-relay-bad-endpoints"
  parent_id = "/subscriptions/0/resourceGroups/rg"
  location  = "northeurope"

  body = {
    sku = {
      name = "Standard"
      tier = "Standard"
    }
  }
}

# In the Cloud Shell subnet, not the private-endpoint subnet: fails.
resource "azurerm_private_endpoint" "relay_cloud_shell_subnet" {
  name                = "relay-cloud-shell-subnet"
  location            = "northeurope"
  resource_group_name = "rg"
  subnet_id           = module.network.cloud_shell_subnet_id

  private_service_connection {
    name                           = "connection"
    private_connection_resource_id = azapi_resource.relay_bad_endpoints.id
    subresource_names              = ["namespace"]
    is_manual_connection           = false
  }

  private_dns_zone_group {
    name                 = "zone"
    private_dns_zone_ids = [azurerm_private_dns_zone.shared.id]
  }
}

# A literal subnet id: fails.
resource "azurerm_private_endpoint" "relay_literal_subnet" {
  name                = "relay-literal-subnet"
  location            = "northeurope"
  resource_group_name = "rg"
  subnet_id           = "/subscriptions/0/resourceGroups/rg/providers/Microsoft.Network/virtualNetworks/tayzu-vnet/subnets/private-endpoints"

  private_service_connection {
    name                           = "connection"
    private_connection_resource_id = azapi_resource.relay_bad_endpoints.id
    subresource_names              = ["namespace"]
    is_manual_connection           = false
  }

  private_dns_zone_group {
    name                 = "zone"
    private_dns_zone_ids = [azurerm_private_dns_zone.shared.id]
  }
}

# No subresource: fails.
resource "azurerm_private_endpoint" "relay_no_subresource" {
  name                = "relay-no-subresource"
  location            = "northeurope"
  resource_group_name = "rg"
  subnet_id           = module.network.private_endpoints_subnet_id

  private_service_connection {
    name                           = "connection"
    private_connection_resource_id = azapi_resource.relay_bad_endpoints.id
    is_manual_connection           = false
  }

  private_dns_zone_group {
    name                 = "zone"
    private_dns_zone_ids = [azurerm_private_dns_zone.shared.id]
  }
}

# Another subresource beside `namespace`: fails.
resource "azurerm_private_endpoint" "relay_extra_subresource" {
  name                = "relay-extra-subresource"
  location            = "northeurope"
  resource_group_name = "rg"
  subnet_id           = module.network.private_endpoints_subnet_id

  private_service_connection {
    name                           = "connection"
    private_connection_resource_id = azapi_resource.relay_bad_endpoints.id
    subresource_names              = ["namespace", "file"]
    is_manual_connection           = false
  }

  private_dns_zone_group {
    name                 = "zone"
    private_dns_zone_ids = [azurerm_private_dns_zone.shared.id]
  }
}

# The `file` subresource of the relay: fails.
resource "azurerm_private_endpoint" "relay_file_subresource" {
  name                = "relay-file-subresource"
  location            = "northeurope"
  resource_group_name = "rg"
  subnet_id           = module.network.private_endpoints_subnet_id

  private_service_connection {
    name                           = "connection"
    private_connection_resource_id = azapi_resource.relay_bad_endpoints.id
    subresource_names              = ["file"]
    is_manual_connection           = false
  }

  private_dns_zone_group {
    name                 = "zone"
    private_dns_zone_ids = [azurerm_private_dns_zone.shared.id]
  }
}

# No zone group, so no A record in a zone: fails.
resource "azurerm_private_endpoint" "relay_no_zone_group" {
  name                = "relay-no-zone-group"
  location            = "northeurope"
  resource_group_name = "rg"
  subnet_id           = module.network.private_endpoints_subnet_id

  private_service_connection {
    name                           = "connection"
    private_connection_resource_id = azapi_resource.relay_bad_endpoints.id
    subresource_names              = ["namespace"]
    is_manual_connection           = false
  }
}

# A literal zone id the IaC does not declare: fails.
resource "azurerm_private_endpoint" "relay_literal_zone" {
  name                = "relay-literal-zone"
  location            = "northeurope"
  resource_group_name = "rg"
  subnet_id           = module.network.private_endpoints_subnet_id

  private_service_connection {
    name                           = "connection"
    private_connection_resource_id = azapi_resource.relay_bad_endpoints.id
    subresource_names              = ["namespace"]
    is_manual_connection           = false
  }

  private_dns_zone_group {
    name                 = "zone"
    private_dns_zone_ids = ["/subscriptions/0/resourceGroups/rg/providers/Microsoft.Network/privateDnsZones/privatelink.servicebus.windows.net"]
  }
}

# The `namespace` subresource of a literal resource id, not a declared relay:
# fails.
resource "azurerm_private_endpoint" "relay_literal_target" {
  name                = "relay-literal-target"
  location            = "northeurope"
  resource_group_name = "rg"
  subnet_id           = module.network.private_endpoints_subnet_id

  private_service_connection {
    name                           = "connection"
    private_connection_resource_id = "/subscriptions/0/resourceGroups/rg/providers/Microsoft.Relay/namespaces/other"
    subresource_names              = ["namespace"]
    is_manual_connection           = false
  }

  private_dns_zone_group {
    name                 = "zone"
    private_dns_zone_ids = [azurerm_private_dns_zone.shared.id]
  }
}

# ---- Storage accounts (azapi) and their private endpoints ----

# Every rule, with a compliant endpoint: both pass.
resource "azapi_resource" "storage_root" {
  type      = "Microsoft.Storage/storageAccounts@2025-06-01"
  name      = "tayzustorageroot"
  parent_id = "/subscriptions/0/resourceGroups/rg"
  location  = "northeurope"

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

# A compliant `file` endpoint of storage_root.
resource "azurerm_private_endpoint" "storage_root" {
  name                = "storage-root"
  location            = "northeurope"
  resource_group_name = "rg"
  subnet_id           = module.network.private_endpoints_subnet_id

  private_service_connection {
    name                           = "connection"
    private_connection_resource_id = azapi_resource.storage_root.id
    subresource_names              = ["file"]
    is_manual_connection           = false
  }

  private_dns_zone_group {
    name                 = "zone"
    private_dns_zone_ids = [azurerm_private_dns_zone.shared.id]
  }
}

# No private endpoint: fails.
resource "azapi_resource" "storage_no_endpoint" {
  type      = "Microsoft.Storage/storageAccounts@2025-06-01"
  name      = "tayzustoragenoendpoi"
  parent_id = "/subscriptions/0/resourceGroups/rg"
  location  = "northeurope"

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

# Public network access enabled: fails.
resource "azapi_resource" "storage_public_enabled" {
  type      = "Microsoft.Storage/storageAccounts@2025-06-01"
  name      = "tayzustoragepublicen"
  parent_id = "/subscriptions/0/resourceGroups/rg"
  location  = "northeurope"

  body = {
    kind = "StorageV2"
    sku = {
      name = "Standard_ZRS"
    }
    properties = {
      publicNetworkAccess      = "Enabled"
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

# A compliant `file` endpoint of storage_public_enabled.
resource "azurerm_private_endpoint" "storage_public_enabled" {
  name                = "storage-public-enabled"
  location            = "northeurope"
  resource_group_name = "rg"
  subnet_id           = module.network.private_endpoints_subnet_id

  private_service_connection {
    name                           = "connection"
    private_connection_resource_id = azapi_resource.storage_public_enabled.id
    subresource_names              = ["file"]
    is_manual_connection           = false
  }

  private_dns_zone_group {
    name                 = "zone"
    private_dns_zone_ids = [azurerm_private_dns_zone.shared.id]
  }
}

# Public network access left to the default: fails.
resource "azapi_resource" "storage_public_unset" {
  type      = "Microsoft.Storage/storageAccounts@2025-06-01"
  name      = "tayzustoragepublicun"
  parent_id = "/subscriptions/0/resourceGroups/rg"
  location  = "northeurope"

  body = {
    kind = "StorageV2"
    sku = {
      name = "Standard_ZRS"
    }
    properties = {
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

# A compliant `file` endpoint of storage_public_unset.
resource "azurerm_private_endpoint" "storage_public_unset" {
  name                = "storage-public-unset"
  location            = "northeurope"
  resource_group_name = "rg"
  subnet_id           = module.network.private_endpoints_subnet_id

  private_service_connection {
    name                           = "connection"
    private_connection_resource_id = azapi_resource.storage_public_unset.id
    subresource_names              = ["file"]
    is_manual_connection           = false
  }

  private_dns_zone_group {
    name                 = "zone"
    private_dns_zone_ids = [azurerm_private_dns_zone.shared.id]
  }
}

# HTTP allowed: fails.
resource "azapi_resource" "storage_https_off" {
  type      = "Microsoft.Storage/storageAccounts@2025-06-01"
  name      = "tayzustoragehttpsoff"
  parent_id = "/subscriptions/0/resourceGroups/rg"
  location  = "northeurope"

  body = {
    kind = "StorageV2"
    sku = {
      name = "Standard_ZRS"
    }
    properties = {
      publicNetworkAccess      = "Disabled"
      supportsHttpsTrafficOnly = false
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

# A compliant `file` endpoint of storage_https_off.
resource "azurerm_private_endpoint" "storage_https_off" {
  name                = "storage-https-off"
  location            = "northeurope"
  resource_group_name = "rg"
  subnet_id           = module.network.private_endpoints_subnet_id

  private_service_connection {
    name                           = "connection"
    private_connection_resource_id = azapi_resource.storage_https_off.id
    subresource_names              = ["file"]
    is_manual_connection           = false
  }

  private_dns_zone_group {
    name                 = "zone"
    private_dns_zone_ids = [azurerm_private_dns_zone.shared.id]
  }
}

# HTTPS only left to the default: fails.
resource "azapi_resource" "storage_https_unset" {
  type      = "Microsoft.Storage/storageAccounts@2025-06-01"
  name      = "tayzustoragehttpsuns"
  parent_id = "/subscriptions/0/resourceGroups/rg"
  location  = "northeurope"

  body = {
    kind = "StorageV2"
    sku = {
      name = "Standard_ZRS"
    }
    properties = {
      publicNetworkAccess   = "Disabled"
      minimumTlsVersion     = "TLS1_2"
      allowBlobPublicAccess = false
      allowSharedKeyAccess  = true
      networkAcls = {
        defaultAction = "Deny"
        bypass        = "None"
      }
    }
  }
}

# A compliant `file` endpoint of storage_https_unset.
resource "azurerm_private_endpoint" "storage_https_unset" {
  name                = "storage-https-unset"
  location            = "northeurope"
  resource_group_name = "rg"
  subnet_id           = module.network.private_endpoints_subnet_id

  private_service_connection {
    name                           = "connection"
    private_connection_resource_id = azapi_resource.storage_https_unset.id
    subresource_names              = ["file"]
    is_manual_connection           = false
  }

  private_dns_zone_group {
    name                 = "zone"
    private_dns_zone_ids = [azurerm_private_dns_zone.shared.id]
  }
}

# TLS 1.0 allowed: fails.
resource "azapi_resource" "storage_tls_1_0" {
  type      = "Microsoft.Storage/storageAccounts@2025-06-01"
  name      = "tayzustoragetls10"
  parent_id = "/subscriptions/0/resourceGroups/rg"
  location  = "northeurope"

  body = {
    kind = "StorageV2"
    sku = {
      name = "Standard_ZRS"
    }
    properties = {
      publicNetworkAccess      = "Disabled"
      supportsHttpsTrafficOnly = true
      minimumTlsVersion        = "TLS1_0"
      allowBlobPublicAccess    = false
      allowSharedKeyAccess     = true
      networkAcls = {
        defaultAction = "Deny"
        bypass        = "None"
      }
    }
  }
}

# A compliant `file` endpoint of storage_tls_1_0.
resource "azurerm_private_endpoint" "storage_tls_1_0" {
  name                = "storage-tls-1-0"
  location            = "northeurope"
  resource_group_name = "rg"
  subnet_id           = module.network.private_endpoints_subnet_id

  private_service_connection {
    name                           = "connection"
    private_connection_resource_id = azapi_resource.storage_tls_1_0.id
    subresource_names              = ["file"]
    is_manual_connection           = false
  }

  private_dns_zone_group {
    name                 = "zone"
    private_dns_zone_ids = [azurerm_private_dns_zone.shared.id]
  }
}

# The minimum TLS version left to the default: fails.
resource "azapi_resource" "storage_tls_unset" {
  type      = "Microsoft.Storage/storageAccounts@2025-06-01"
  name      = "tayzustoragetlsunset"
  parent_id = "/subscriptions/0/resourceGroups/rg"
  location  = "northeurope"

  body = {
    kind = "StorageV2"
    sku = {
      name = "Standard_ZRS"
    }
    properties = {
      publicNetworkAccess      = "Disabled"
      supportsHttpsTrafficOnly = true
      allowBlobPublicAccess    = false
      allowSharedKeyAccess     = true
      networkAcls = {
        defaultAction = "Deny"
        bypass        = "None"
      }
    }
  }
}

# A compliant `file` endpoint of storage_tls_unset.
resource "azurerm_private_endpoint" "storage_tls_unset" {
  name                = "storage-tls-unset"
  location            = "northeurope"
  resource_group_name = "rg"
  subnet_id           = module.network.private_endpoints_subnet_id

  private_service_connection {
    name                           = "connection"
    private_connection_resource_id = azapi_resource.storage_tls_unset.id
    subresource_names              = ["file"]
    is_manual_connection           = false
  }

  private_dns_zone_group {
    name                 = "zone"
    private_dns_zone_ids = [azurerm_private_dns_zone.shared.id]
  }
}

# Anonymous blob access allowed: fails.
resource "azapi_resource" "storage_blob_public_on" {
  type      = "Microsoft.Storage/storageAccounts@2025-06-01"
  name      = "tayzustorageblobpubl"
  parent_id = "/subscriptions/0/resourceGroups/rg"
  location  = "northeurope"

  body = {
    kind = "StorageV2"
    sku = {
      name = "Standard_ZRS"
    }
    properties = {
      publicNetworkAccess      = "Disabled"
      supportsHttpsTrafficOnly = true
      minimumTlsVersion        = "TLS1_2"
      allowBlobPublicAccess    = true
      allowSharedKeyAccess     = true
      networkAcls = {
        defaultAction = "Deny"
        bypass        = "None"
      }
    }
  }
}

# A compliant `file` endpoint of storage_blob_public_on.
resource "azurerm_private_endpoint" "storage_blob_public_on" {
  name                = "storage-blob-public-on"
  location            = "northeurope"
  resource_group_name = "rg"
  subnet_id           = module.network.private_endpoints_subnet_id

  private_service_connection {
    name                           = "connection"
    private_connection_resource_id = azapi_resource.storage_blob_public_on.id
    subresource_names              = ["file"]
    is_manual_connection           = false
  }

  private_dns_zone_group {
    name                 = "zone"
    private_dns_zone_ids = [azurerm_private_dns_zone.shared.id]
  }
}

# Shared key off, so Cloud Shell cannot mount the share (Q78): fails.
resource "azapi_resource" "storage_shared_key_off" {
  type      = "Microsoft.Storage/storageAccounts@2025-06-01"
  name      = "tayzustoragesharedke"
  parent_id = "/subscriptions/0/resourceGroups/rg"
  location  = "northeurope"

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
      allowSharedKeyAccess     = false
      networkAcls = {
        defaultAction = "Deny"
        bypass        = "None"
      }
    }
  }
}

# A compliant `file` endpoint of storage_shared_key_off.
resource "azurerm_private_endpoint" "storage_shared_key_off" {
  name                = "storage-shared-key-off"
  location            = "northeurope"
  resource_group_name = "rg"
  subnet_id           = module.network.private_endpoints_subnet_id

  private_service_connection {
    name                           = "connection"
    private_connection_resource_id = azapi_resource.storage_shared_key_off.id
    subresource_names              = ["file"]
    is_manual_connection           = false
  }

  private_dns_zone_group {
    name                 = "zone"
    private_dns_zone_ids = [azurerm_private_dns_zone.shared.id]
  }
}

# The network rules allow by default: fails.
resource "azapi_resource" "storage_acl_allow" {
  type      = "Microsoft.Storage/storageAccounts@2025-06-01"
  name      = "tayzustorageaclallow"
  parent_id = "/subscriptions/0/resourceGroups/rg"
  location  = "northeurope"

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
        defaultAction = "Allow"
        bypass        = "None"
      }
    }
  }
}

# A compliant `file` endpoint of storage_acl_allow.
resource "azurerm_private_endpoint" "storage_acl_allow" {
  name                = "storage-acl-allow"
  location            = "northeurope"
  resource_group_name = "rg"
  subnet_id           = module.network.private_endpoints_subnet_id

  private_service_connection {
    name                           = "connection"
    private_connection_resource_id = azapi_resource.storage_acl_allow.id
    subresource_names              = ["file"]
    is_manual_connection           = false
  }

  private_dns_zone_group {
    name                 = "zone"
    private_dns_zone_ids = [azurerm_private_dns_zone.shared.id]
  }
}

# The network rules let Azure services bypass them: fails.
resource "azapi_resource" "storage_acl_bypass" {
  type      = "Microsoft.Storage/storageAccounts@2025-06-01"
  name      = "tayzustorageaclbypas"
  parent_id = "/subscriptions/0/resourceGroups/rg"
  location  = "northeurope"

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
        bypass        = "AzureServices"
      }
    }
  }
}

# A compliant `file` endpoint of storage_acl_bypass.
resource "azurerm_private_endpoint" "storage_acl_bypass" {
  name                = "storage-acl-bypass"
  location            = "northeurope"
  resource_group_name = "rg"
  subnet_id           = module.network.private_endpoints_subnet_id

  private_service_connection {
    name                           = "connection"
    private_connection_resource_id = azapi_resource.storage_acl_bypass.id
    subresource_names              = ["file"]
    is_manual_connection           = false
  }

  private_dns_zone_group {
    name                 = "zone"
    private_dns_zone_ids = [azurerm_private_dns_zone.shared.id]
  }
}

# No network rules: fails.
resource "azapi_resource" "storage_acl_unset" {
  type      = "Microsoft.Storage/storageAccounts@2025-06-01"
  name      = "tayzustorageaclunset"
  parent_id = "/subscriptions/0/resourceGroups/rg"
  location  = "northeurope"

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
    }
  }
}

# A compliant `file` endpoint of storage_acl_unset.
resource "azurerm_private_endpoint" "storage_acl_unset" {
  name                = "storage-acl-unset"
  location            = "northeurope"
  resource_group_name = "rg"
  subnet_id           = module.network.private_endpoints_subnet_id

  private_service_connection {
    name                           = "connection"
    private_connection_resource_id = azapi_resource.storage_acl_unset.id
    subresource_names              = ["file"]
    is_manual_connection           = false
  }

  private_dns_zone_group {
    name                 = "zone"
    private_dns_zone_ids = [azurerm_private_dns_zone.shared.id]
  }
}

# Locally redundant, not ZRS: fails.
resource "azapi_resource" "storage_lrs" {
  type      = "Microsoft.Storage/storageAccounts@2025-06-01"
  name      = "tayzustoragelrs"
  parent_id = "/subscriptions/0/resourceGroups/rg"
  location  = "northeurope"

  body = {
    kind = "StorageV2"
    sku = {
      name = "Standard_LRS"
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

# A compliant `file` endpoint of storage_lrs.
resource "azurerm_private_endpoint" "storage_lrs" {
  name                = "storage-lrs"
  location            = "northeurope"
  resource_group_name = "rg"
  subnet_id           = module.network.private_endpoints_subnet_id

  private_service_connection {
    name                           = "connection"
    private_connection_resource_id = azapi_resource.storage_lrs.id
    subresource_names              = ["file"]
    is_manual_connection           = false
  }

  private_dns_zone_group {
    name                 = "zone"
    private_dns_zone_ids = [azurerm_private_dns_zone.shared.id]
  }
}

# No sku: fails.
resource "azapi_resource" "storage_sku_unset" {
  type      = "Microsoft.Storage/storageAccounts@2025-06-01"
  name      = "tayzustorageskuunset"
  parent_id = "/subscriptions/0/resourceGroups/rg"
  location  = "northeurope"

  body = {
    kind = "StorageV2"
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

# A compliant `file` endpoint of storage_sku_unset.
resource "azurerm_private_endpoint" "storage_sku_unset" {
  name                = "storage-sku-unset"
  location            = "northeurope"
  resource_group_name = "rg"
  subnet_id           = module.network.private_endpoints_subnet_id

  private_service_connection {
    name                           = "connection"
    private_connection_resource_id = azapi_resource.storage_sku_unset.id
    subresource_names              = ["file"]
    is_manual_connection           = false
  }

  private_dns_zone_group {
    name                 = "zone"
    private_dns_zone_ids = [azurerm_private_dns_zone.shared.id]
  }
}

# Kind Storage, not StorageV2: fails.
resource "azapi_resource" "storage_kind_v1" {
  type      = "Microsoft.Storage/storageAccounts@2025-06-01"
  name      = "tayzustoragekindv1"
  parent_id = "/subscriptions/0/resourceGroups/rg"
  location  = "northeurope"

  body = {
    kind = "Storage"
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

# A compliant `file` endpoint of storage_kind_v1.
resource "azurerm_private_endpoint" "storage_kind_v1" {
  name                = "storage-kind-v1"
  location            = "northeurope"
  resource_group_name = "rg"
  subnet_id           = module.network.private_endpoints_subnet_id

  private_service_connection {
    name                           = "connection"
    private_connection_resource_id = azapi_resource.storage_kind_v1.id
    subresource_names              = ["file"]
    is_manual_connection           = false
  }

  private_dns_zone_group {
    name                 = "zone"
    private_dns_zone_ids = [azurerm_private_dns_zone.shared.id]
  }
}

# Exports the whole response, keys included in the state (Q81): fails.
resource "azapi_resource" "storage_exports_all" {
  type      = "Microsoft.Storage/storageAccounts@2025-06-01"
  name      = "tayzustorageexportsa"
  parent_id = "/subscriptions/0/resourceGroups/rg"
  location  = "northeurope"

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

  response_export_values = ["*"]
}

# A compliant `file` endpoint of storage_exports_all.
resource "azurerm_private_endpoint" "storage_exports_all" {
  name                = "storage-exports-all"
  location            = "northeurope"
  resource_group_name = "rg"
  subnet_id           = module.network.private_endpoints_subnet_id

  private_service_connection {
    name                           = "connection"
    private_connection_resource_id = azapi_resource.storage_exports_all.id
    subresource_names              = ["file"]
    is_manual_connection           = false
  }

  private_dns_zone_group {
    name                 = "zone"
    private_dns_zone_ids = [azurerm_private_dns_zone.shared.id]
  }
}

# Exports a key-free path: still fails, D17 says no export at all (Q81).
resource "azapi_resource" "storage_exports_host" {
  type      = "Microsoft.Storage/storageAccounts@2025-06-01"
  name      = "tayzustorageexportsh"
  parent_id = "/subscriptions/0/resourceGroups/rg"
  location  = "northeurope"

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

  response_export_values = ["properties.primaryEndpoints"]
}

# A compliant `file` endpoint of storage_exports_host.
resource "azurerm_private_endpoint" "storage_exports_host" {
  name                = "storage-exports-host"
  location            = "northeurope"
  resource_group_name = "rg"
  subnet_id           = module.network.private_endpoints_subnet_id

  private_service_connection {
    name                           = "connection"
    private_connection_resource_id = azapi_resource.storage_exports_host.id
    subresource_names              = ["file"]
    is_manual_connection           = false
  }

  private_dns_zone_group {
    name                 = "zone"
    private_dns_zone_ids = [azurerm_private_dns_zone.shared.id]
  }
}

# Connected only to endpoints that fail: fails.
resource "azapi_resource" "storage_bad_endpoints" {
  type      = "Microsoft.Storage/storageAccounts@2025-06-01"
  name      = "tayzustoragebadendpo"
  parent_id = "/subscriptions/0/resourceGroups/rg"
  location  = "northeurope"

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

# In the Cloud Shell subnet: fails.
resource "azurerm_private_endpoint" "storage_cloud_shell_subnet" {
  name                = "storage-cloud-shell-subnet"
  location            = "northeurope"
  resource_group_name = "rg"
  subnet_id           = module.network.cloud_shell_subnet_id

  private_service_connection {
    name                           = "connection"
    private_connection_resource_id = azapi_resource.storage_bad_endpoints.id
    subresource_names              = ["file"]
    is_manual_connection           = false
  }

  private_dns_zone_group {
    name                 = "zone"
    private_dns_zone_ids = [azurerm_private_dns_zone.shared.id]
  }
}

# The `blob` subresource, not `file`: fails.
resource "azurerm_private_endpoint" "storage_blob_subresource" {
  name                = "storage-blob-subresource"
  location            = "northeurope"
  resource_group_name = "rg"
  subnet_id           = module.network.private_endpoints_subnet_id

  private_service_connection {
    name                           = "connection"
    private_connection_resource_id = azapi_resource.storage_bad_endpoints.id
    subresource_names              = ["blob"]
    is_manual_connection           = false
  }

  private_dns_zone_group {
    name                 = "zone"
    private_dns_zone_ids = [azurerm_private_dns_zone.shared.id]
  }
}

# Another subresource beside `file`: fails.
resource "azurerm_private_endpoint" "storage_extra_subresource" {
  name                = "storage-extra-subresource"
  location            = "northeurope"
  resource_group_name = "rg"
  subnet_id           = module.network.private_endpoints_subnet_id

  private_service_connection {
    name                           = "connection"
    private_connection_resource_id = azapi_resource.storage_bad_endpoints.id
    subresource_names              = ["file", "blob"]
    is_manual_connection           = false
  }

  private_dns_zone_group {
    name                 = "zone"
    private_dns_zone_ids = [azurerm_private_dns_zone.shared.id]
  }
}

# No zone group: fails.
resource "azurerm_private_endpoint" "storage_no_zone_group" {
  name                = "storage-no-zone-group"
  location            = "northeurope"
  resource_group_name = "rg"
  subnet_id           = module.network.private_endpoints_subnet_id

  private_service_connection {
    name                           = "connection"
    private_connection_resource_id = azapi_resource.storage_bad_endpoints.id
    subresource_names              = ["file"]
    is_manual_connection           = false
  }
}

# The `namespace` subresource of the storage account: fails.
resource "azurerm_private_endpoint" "storage_namespace_subresource" {
  name                = "storage-namespace-subresource"
  location            = "northeurope"
  resource_group_name = "rg"
  subnet_id           = module.network.private_endpoints_subnet_id

  private_service_connection {
    name                           = "connection"
    private_connection_resource_id = azapi_resource.storage_bad_endpoints.id
    subresource_names              = ["namespace"]
    is_manual_connection           = false
  }

  private_dns_zone_group {
    name                 = "zone"
    private_dns_zone_ids = [azurerm_private_dns_zone.shared.id]
  }
}

# The `file` subresource of a literal resource id: fails.
resource "azurerm_private_endpoint" "storage_literal_target" {
  name                = "storage-literal-target"
  location            = "northeurope"
  resource_group_name = "rg"
  subnet_id           = module.network.private_endpoints_subnet_id

  private_service_connection {
    name                           = "connection"
    private_connection_resource_id = "/subscriptions/0/resourceGroups/rg/providers/Microsoft.Storage/storageAccounts/other"
    subresource_names              = ["file"]
    is_manual_connection           = false
  }

  private_dns_zone_group {
    name                 = "zone"
    private_dns_zone_ids = [azurerm_private_dns_zone.shared.id]
  }
}

# ---- File services ----

# Share soft delete on, the parent a declared account: passes.
resource "azapi_resource" "file_service_root" {
  type      = "Microsoft.Storage/storageAccounts/fileServices@2025-06-01"
  name      = "default"
  parent_id = azapi_resource.storage_root.id

  body = {
    properties = {
      shareDeleteRetentionPolicy = {
        enabled = true
        days    = 7
      }
    }
  }
}

# Share soft delete off: fails.
resource "azapi_resource" "file_service_soft_delete_off" {
  type      = "Microsoft.Storage/storageAccounts/fileServices@2025-06-01"
  name      = "default"
  parent_id = azapi_resource.storage_root.id

  body = {
    properties = {
      shareDeleteRetentionPolicy = {
        enabled = false
        days    = 7
      }
    }
  }
}

# Share soft delete left to the default: fails.
resource "azapi_resource" "file_service_soft_delete_unset" {
  type      = "Microsoft.Storage/storageAccounts/fileServices@2025-06-01"
  name      = "default"
  parent_id = azapi_resource.storage_root.id

  body = {
    properties = {
    }
  }
}

# A literal parent id: fails.
resource "azapi_resource" "file_service_literal_parent" {
  type      = "Microsoft.Storage/storageAccounts/fileServices@2025-06-01"
  name      = "default"
  parent_id = "/subscriptions/0/resourceGroups/rg/providers/Microsoft.Storage/storageAccounts/other"

  body = {
    properties = {
      shareDeleteRetentionPolicy = {
        enabled = true
        days    = 7
      }
    }
  }
}

# ---- Outside this policy ----

# Another azapi type (the ACS resource of task 7.x): passes.
resource "azapi_resource" "acs" {
  type      = "Microsoft.Communication/communicationServices@2026-03-18"
  name      = "tayzu-acs"
  parent_id = "/subscriptions/0/resourceGroups/rg"
  location  = "global"

  body = {
    properties = {
      dataLocation = "Europe"
    }
  }
}

# A share, checked by the test's reading, not by the policy: passes.
resource "azapi_resource" "share_root" {
  type      = "Microsoft.Storage/storageAccounts/fileServices/shares@2025-06-01"
  name      = "cloud-shell"
  parent_id = azapi_resource.file_service_root.id

  body = {
    properties = {
      shareQuota = 6
    }
  }
}

# The vault's endpoint, another service: passes.
resource "azurerm_private_endpoint" "vault" {
  name                = "vault"
  location            = "northeurope"
  resource_group_name = "rg"
  subnet_id           = module.network.private_endpoints_subnet_id

  private_service_connection {
    name                           = "connection"
    private_connection_resource_id = azurerm_key_vault.other.id
    subresource_names              = ["vault"]
    is_manual_connection           = false
  }

  private_dns_zone_group {
    name                 = "zone"
    private_dns_zone_ids = [azurerm_private_dns_zone.shared.id]
  }
}
