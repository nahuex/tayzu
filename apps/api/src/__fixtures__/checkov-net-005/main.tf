# The self-test root of policy TAYZU_NET_005 (046 task 5.3, design D4): a
# private endpoint for the vault in the private-endpoint subnet with the
# `vault` subresource and a zone group, and every private DNS zone linked to
# the network module's VNET. Read by apps/api/src/infra-network.test.ts only;
# never applied, never part of infra/.

variable "region" {
  type = string
}

module "network" {
  source   = "./modules/network"
  location = var.region
}

module "vault" {
  source                     = "./modules/vault"
  location                   = var.region
  private_endpoint_subnet_id = module.network.private_endpoints_subnet_id
  virtual_network_id         = module.network.virtual_network_id
}

module "database" {
  source              = "./modules/database"
  location            = var.region
  server_name         = "tayzu-fixture-postgres"
  delegated_subnet_id = module.network.database_subnet_id
  virtual_network_id  = module.network.virtual_network_id
}

# A second VNET, which is not the environment's.
resource "azurerm_virtual_network" "other" {
  name                = "other-vnet"
  location            = var.region
  resource_group_name = "rg"
  address_space       = ["10.30.0.0/16"]
}

resource "azurerm_storage_account" "other" {
  name                     = "tayzuother"
  resource_group_name      = "rg"
  location                 = var.region
  account_tier             = "Standard"
  account_replication_type = "LRS"
}

# ---- Key vaults ----

# Connected to one endpoint, which passes: passes.
resource "azurerm_key_vault" "root" {
  name                          = "tayzu-root-kv"
  location                      = var.region
  resource_group_name           = "rg"
  tenant_id                     = "tenant"
  sku_name                      = "standard"
  rbac_authorization_enabled    = true
  public_network_access_enabled = false
}

# Connected only to the endpoints that fail: fails.
resource "azurerm_key_vault" "bad_endpoints" {
  name                          = "tayzu-bad-kv"
  location                      = var.region
  resource_group_name           = "rg"
  tenant_id                     = "tenant"
  sku_name                      = "standard"
  rbac_authorization_enabled    = true
  public_network_access_enabled = false
}

# No private endpoint at all: fails.
resource "azurerm_key_vault" "no_endpoint" {
  name                          = "tayzu-no-pe-kv"
  location                      = var.region
  resource_group_name           = "rg"
  tenant_id                     = "tenant"
  sku_name                      = "standard"
  rbac_authorization_enabled    = true
  public_network_access_enabled = false
}

# ---- Private DNS zones and their links ----

# Linked to the network module's VNET in the same module: both pass.
resource "azurerm_private_dns_zone" "root_linked" {
  name                = "privatelink.vaultcore.azure.net"
  resource_group_name = "rg"
}

resource "azurerm_private_dns_zone_virtual_network_link" "root_linked" {
  name                = "root-linked"
  resource_group_name = "rg"
  private_dns_zone_id = azurerm_private_dns_zone.root_linked.id
  virtual_network_id  = module.network.virtual_network_id
}

# A zone with no link: fails.
resource "azurerm_private_dns_zone" "unlinked" {
  name                = "unlinked.private.postgres.database.azure.com"
  resource_group_name = "rg"
}

# A zone linked only to another VNET: the zone and the link fail.
resource "azurerm_private_dns_zone" "other_vnet" {
  name                = "other.private.postgres.database.azure.com"
  resource_group_name = "rg"
}

resource "azurerm_private_dns_zone_virtual_network_link" "other_vnet" {
  name                = "other-vnet"
  resource_group_name = "rg"
  private_dns_zone_id = azurerm_private_dns_zone.other_vnet.id
  virtual_network_id  = azurerm_virtual_network.other.id
}

# A zone linked to a literal VNET id: the zone and the link fail.
resource "azurerm_private_dns_zone" "literal_vnet" {
  name                = "literal.private.postgres.database.azure.com"
  resource_group_name = "rg"
}

resource "azurerm_private_dns_zone_virtual_network_link" "literal_vnet" {
  name                = "literal-vnet"
  resource_group_name = "rg"
  private_dns_zone_id = azurerm_private_dns_zone.literal_vnet.id
  virtual_network_id  = "/subscriptions/0/resourceGroups/rg/providers/Microsoft.Network/virtualNetworks/tayzu-vnet"
}

# A link to a literal zone id the IaC does not declare: fails.
resource "azurerm_private_dns_zone_virtual_network_link" "literal_zone" {
  name                = "literal-zone"
  resource_group_name = "rg"
  private_dns_zone_id = "/subscriptions/0/resourceGroups/rg/providers/Microsoft.Network/privateDnsZones/privatelink.vaultcore.azure.net"
  virtual_network_id  = module.network.virtual_network_id
}

# A zone linked to the VNET and to another VNET: the zone and the second link
# fail, the first link passes.
resource "azurerm_private_dns_zone" "half_linked" {
  name                = "half.private.postgres.database.azure.com"
  resource_group_name = "rg"
}

resource "azurerm_private_dns_zone_virtual_network_link" "half_good" {
  name                = "half-good"
  resource_group_name = "rg"
  private_dns_zone_id = azurerm_private_dns_zone.half_linked.id
  virtual_network_id  = module.network.virtual_network_id
}

resource "azurerm_private_dns_zone_virtual_network_link" "half_bad" {
  name                = "half-bad"
  resource_group_name = "rg"
  private_dns_zone_id = azurerm_private_dns_zone.half_linked.id
  virtual_network_id  = azurerm_virtual_network.other.id
}

# ---- Private endpoints ----

# The vault's endpoint in the private-endpoint subnet, the `vault`
# subresource, a zone group with a declared zone: passes.
resource "azurerm_private_endpoint" "vault" {
  name                = "vault"
  location            = var.region
  resource_group_name = "rg"
  subnet_id           = module.network.private_endpoints_subnet_id

  private_service_connection {
    name                           = "vault"
    private_connection_resource_id = azurerm_key_vault.root.id
    subresource_names              = ["vault"]
    is_manual_connection           = false
  }

  private_dns_zone_group {
    name                 = "vault"
    private_dns_zone_ids = [azurerm_private_dns_zone.root_linked.id]
  }
}

# The vault's endpoint in the database subnet: fails.
resource "azurerm_private_endpoint" "vault_database_subnet" {
  name                = "vault-database-subnet"
  location            = var.region
  resource_group_name = "rg"
  subnet_id           = module.network.database_subnet_id

  private_service_connection {
    name                           = "vault"
    private_connection_resource_id = azurerm_key_vault.bad_endpoints.id
    subresource_names              = ["vault"]
    is_manual_connection           = false
  }

  private_dns_zone_group {
    name                 = "vault"
    private_dns_zone_ids = [azurerm_private_dns_zone.root_linked.id]
  }
}

# The vault's endpoint in a literal subnet id: fails.
resource "azurerm_private_endpoint" "vault_literal_subnet" {
  name                = "vault-literal-subnet"
  location            = var.region
  resource_group_name = "rg"
  subnet_id           = "/subscriptions/0/resourceGroups/rg/providers/Microsoft.Network/virtualNetworks/tayzu-vnet/subnets/private-endpoints"

  private_service_connection {
    name                           = "vault"
    private_connection_resource_id = azurerm_key_vault.bad_endpoints.id
    subresource_names              = ["vault"]
    is_manual_connection           = false
  }

  private_dns_zone_group {
    name                 = "vault"
    private_dns_zone_ids = [azurerm_private_dns_zone.root_linked.id]
  }
}

# An endpoint to the vault with no subresource: fails.
resource "azurerm_private_endpoint" "vault_no_subresource" {
  name                = "vault-no-subresource"
  location            = var.region
  resource_group_name = "rg"
  subnet_id           = module.network.private_endpoints_subnet_id

  private_service_connection {
    name                           = "vault"
    private_connection_resource_id = azurerm_key_vault.bad_endpoints.id
    is_manual_connection           = false
  }

  private_dns_zone_group {
    name                 = "vault"
    private_dns_zone_ids = [azurerm_private_dns_zone.root_linked.id]
  }
}

# An endpoint to the vault with another subresource beside `vault`: fails.
resource "azurerm_private_endpoint" "vault_extra_subresource" {
  name                = "vault-extra-subresource"
  location            = var.region
  resource_group_name = "rg"
  subnet_id           = module.network.private_endpoints_subnet_id

  private_service_connection {
    name                           = "vault"
    private_connection_resource_id = azurerm_key_vault.bad_endpoints.id
    subresource_names              = ["vault", "managedhsm"]
    is_manual_connection           = false
  }

  private_dns_zone_group {
    name                 = "vault"
    private_dns_zone_ids = [azurerm_private_dns_zone.root_linked.id]
  }
}

# The `vault` subresource of a literal resource id, not the declared vault:
# fails.
resource "azurerm_private_endpoint" "vault_literal_target" {
  name                = "vault-literal-target"
  location            = var.region
  resource_group_name = "rg"
  subnet_id           = module.network.private_endpoints_subnet_id

  private_service_connection {
    name                           = "vault"
    private_connection_resource_id = "/subscriptions/0/resourceGroups/rg/providers/Microsoft.KeyVault/vaults/other"
    subresource_names              = ["vault"]
    is_manual_connection           = false
  }

  private_dns_zone_group {
    name                 = "vault"
    private_dns_zone_ids = [azurerm_private_dns_zone.root_linked.id]
  }
}

# The vault's endpoint with no zone group, so no A record in the zone: fails.
resource "azurerm_private_endpoint" "vault_no_dns_zone_group" {
  name                = "vault-no-dns-zone-group"
  location            = var.region
  resource_group_name = "rg"
  subnet_id           = module.network.private_endpoints_subnet_id

  private_service_connection {
    name                           = "vault"
    private_connection_resource_id = azurerm_key_vault.bad_endpoints.id
    subresource_names              = ["vault"]
    is_manual_connection           = false
  }
}

# The vault's endpoint with a literal zone id the IaC does not declare: fails.
resource "azurerm_private_endpoint" "vault_literal_dns_zone" {
  name                = "vault-literal-dns-zone"
  location            = var.region
  resource_group_name = "rg"
  subnet_id           = module.network.private_endpoints_subnet_id

  private_service_connection {
    name                           = "vault"
    private_connection_resource_id = azurerm_key_vault.bad_endpoints.id
    subresource_names              = ["vault"]
    is_manual_connection           = false
  }

  private_dns_zone_group {
    name                 = "vault"
    private_dns_zone_ids = ["/subscriptions/0/resourceGroups/rg/providers/Microsoft.Network/privateDnsZones/privatelink.vaultcore.azure.net"]
  }
}

# An endpoint of another service is outside this policy (task 5.6 has its
# own): passes wherever it is.
resource "azurerm_private_endpoint" "other_service" {
  name                = "other-service"
  location            = var.region
  resource_group_name = "rg"
  subnet_id           = module.network.database_subnet_id

  private_service_connection {
    name                           = "blob"
    private_connection_resource_id = azurerm_storage_account.other.id
    subresource_names              = ["blob"]
    is_manual_connection           = false
  }
}
