# The self-test root of policy TAYZU_NET_008 (046 task 4.4, design D6; N12):
# peer-to-peer encryption is on in the Container Apps environment, through an
# azapi_update_resource that sets
# properties.peerTrafficConfiguration.encryption.enabled (azurerm 5.14.0 does
# not expose it). Read by apps/api/src/infra-network.test.ts only; never
# applied, never part of infra/.

# Peer-to-peer encryption on: passes.
resource "azurerm_container_app_environment" "encrypted" {
  name                = "cae-encrypted"
  location            = "northeurope"
  resource_group_name = "rg"
}

resource "azapi_update_resource" "encrypted_peer_traffic" {
  type        = "Microsoft.App/managedEnvironments@2025-01-01"
  resource_id = azurerm_container_app_environment.encrypted.id
  body = {
    properties = {
      peerTrafficConfiguration = {
        encryption = {
          enabled = true
        }
      }
    }
  }
}

# Peer-to-peer encryption off: fails.
resource "azurerm_container_app_environment" "encryption_off" {
  name                = "cae-encryption-off"
  location            = "northeurope"
  resource_group_name = "rg"
}

resource "azapi_update_resource" "encryption_off_peer_traffic" {
  type        = "Microsoft.App/managedEnvironments@2025-01-01"
  resource_id = azurerm_container_app_environment.encryption_off.id
  body = {
    properties = {
      peerTrafficConfiguration = {
        encryption = {
          enabled = false
        }
      }
    }
  }
}

# Peer-to-peer encryption never set (Azure's default is off): fails.
resource "azurerm_container_app_environment" "encryption_unset" {
  name                = "cae-encryption-unset"
  location            = "northeurope"
  resource_group_name = "rg"
}

# Only azurerm's mutual_tls_enabled, which is peerAuthentication.mtls, not
# peer-to-peer encryption: fails.
resource "azurerm_container_app_environment" "mutual_tls_only" {
  name                = "cae-mutual-tls-only"
  location            = "northeurope"
  resource_group_name = "rg"
  mutual_tls_enabled  = true
}

# The update targets another resource type: fails.
resource "azurerm_container_app_environment" "wrong_type" {
  name                = "cae-wrong-type"
  location            = "northeurope"
  resource_group_name = "rg"
}

resource "azapi_update_resource" "wrong_type_peer_traffic" {
  type        = "Microsoft.App/containerApps@2025-01-01"
  resource_id = azurerm_container_app_environment.wrong_type.id
  body = {
    properties = {
      peerTrafficConfiguration = {
        encryption = {
          enabled = true
        }
      }
    }
  }
}
