# The self-test root of policy TAYZU_DB_001 (046 task 5.1, design D4;
# ADR-0024; Q7, Q53, Q70): the server runs major 18 on a General Purpose SKU,
# in the network module's delegated database subnet, with a private DNS zone
# the IaC declares and public network access off. Read by
# apps/api/src/infra-database.test.ts only; never applied, never part of
# infra/.

variable "region" {
  type = string
}

# D4: "the SKU is a variable, `GP_Standard_D2ds_v5` from task 1.2".
variable "database_sku_name" {
  type = string
}

module "network" {
  source   = "./modules/network"
  location = var.region
}

module "database" {
  source              = "./modules/database"
  location            = var.region
  sku_name            = var.database_sku_name
  delegated_subnet_id = module.network.database_subnet_id
  private_dns_zone_id = module.network.postgres_private_dns_zone_id
}

resource "azurerm_private_dns_zone" "root" {
  name                = "root.postgres.database.azure.com"
  resource_group_name = "rg"
}

resource "azurerm_storage_account" "other" {
  name                     = "tayzuother"
  resource_group_name      = "rg"
  location                 = "northeurope"
  account_tier             = "Standard"
  account_replication_type = "LRS"
}

# Major 18, a literal General Purpose SKU, the delegated database subnet, a
# zone of the same module, no public access: passes.
resource "azurerm_postgresql_flexible_server" "private" {
  name                          = "private"
  location                      = var.region
  resource_group_name           = "rg"
  version                       = "18"
  sku_name                      = "GP_Standard_D2ds_v5"
  delegated_subnet_id           = module.network.database_subnet_id
  private_dns_zone_id           = azurerm_private_dns_zone.root.id
  public_network_access_enabled = false
}

# A Burstable SKU (not General Purpose, Q7; not offered in North Europe,
# Q53): fails.
resource "azurerm_postgresql_flexible_server" "burstable" {
  name                          = "burstable"
  location                      = var.region
  resource_group_name           = "rg"
  version                       = "18"
  sku_name                      = "B_Standard_B1ms"
  delegated_subnet_id           = module.network.database_subnet_id
  private_dns_zone_id           = azurerm_private_dns_zone.root.id
  public_network_access_enabled = false
}

# A Memory Optimized SKU (not General Purpose, Q7): fails.
resource "azurerm_postgresql_flexible_server" "memory_optimized" {
  name                          = "memory-optimized"
  location                      = var.region
  resource_group_name           = "rg"
  version                       = "18"
  sku_name                      = "MO_Standard_E2ds_v5"
  delegated_subnet_id           = module.network.database_subnet_id
  private_dns_zone_id           = azurerm_private_dns_zone.root.id
  public_network_access_enabled = false
}

# Major 17: fails.
resource "azurerm_postgresql_flexible_server" "major_17" {
  name                          = "major-17"
  location                      = var.region
  resource_group_name           = "rg"
  version                       = "17"
  sku_name                      = "GP_Standard_D2ds_v5"
  delegated_subnet_id           = module.network.database_subnet_id
  private_dns_zone_id           = azurerm_private_dns_zone.root.id
  public_network_access_enabled = false
}

# The major left to the provider's default: fails.
resource "azurerm_postgresql_flexible_server" "version_unset" {
  name                          = "version-unset"
  location                      = var.region
  resource_group_name           = "rg"
  sku_name                      = "GP_Standard_D2ds_v5"
  delegated_subnet_id           = module.network.database_subnet_id
  private_dns_zone_id           = azurerm_private_dns_zone.root.id
  public_network_access_enabled = false
}

# Public access: no subnet, no zone, public network access on: fails.
resource "azurerm_postgresql_flexible_server" "public" {
  name                          = "public"
  location                      = var.region
  resource_group_name           = "rg"
  version                       = "18"
  sku_name                      = "GP_Standard_D2ds_v5"
  public_network_access_enabled = true
}

# A literal subnet id: fails (the subnet is the one the IaC declares).
resource "azurerm_postgresql_flexible_server" "literal_subnet" {
  name                          = "literal-subnet"
  location                      = var.region
  resource_group_name           = "rg"
  version                       = "18"
  sku_name                      = "GP_Standard_D2ds_v5"
  delegated_subnet_id           = "/subscriptions/0/resourceGroups/rg/providers/Microsoft.Network/virtualNetworks/tayzu-vnet/subnets/database"
  private_dns_zone_id           = azurerm_private_dns_zone.root.id
  public_network_access_enabled = false
}

# The private-endpoint subnet instead of the delegated database subnet: fails.
resource "azurerm_postgresql_flexible_server" "other_subnet" {
  name                          = "other-subnet"
  location                      = var.region
  resource_group_name           = "rg"
  version                       = "18"
  sku_name                      = "GP_Standard_D2ds_v5"
  delegated_subnet_id           = module.network.private_endpoints_subnet_id
  private_dns_zone_id           = azurerm_private_dns_zone.root.id
  public_network_access_enabled = false
}

# In the subnet but with no private DNS zone: fails.
resource "azurerm_postgresql_flexible_server" "no_dns_zone" {
  name                          = "no-dns-zone"
  location                      = var.region
  resource_group_name           = "rg"
  version                       = "18"
  sku_name                      = "GP_Standard_D2ds_v5"
  delegated_subnet_id           = module.network.database_subnet_id
  public_network_access_enabled = false
}

# A literal private DNS zone id the IaC does not declare: fails.
resource "azurerm_postgresql_flexible_server" "literal_dns_zone" {
  name                          = "literal-dns-zone"
  location                      = var.region
  resource_group_name           = "rg"
  version                       = "18"
  sku_name                      = "GP_Standard_D2ds_v5"
  delegated_subnet_id           = module.network.database_subnet_id
  private_dns_zone_id           = "/subscriptions/0/resourceGroups/rg/providers/Microsoft.Network/privateDnsZones/other.postgres.database.azure.com"
  public_network_access_enabled = false
}

# Another resource's id as the private DNS zone: fails.
resource "azurerm_postgresql_flexible_server" "other_dns_zone" {
  name                          = "other-dns-zone"
  location                      = var.region
  resource_group_name           = "rg"
  version                       = "18"
  sku_name                      = "GP_Standard_D2ds_v5"
  delegated_subnet_id           = module.network.database_subnet_id
  private_dns_zone_id           = azurerm_storage_account.other.id
  public_network_access_enabled = false
}

# Public network access on beside the delegated subnet: fails.
resource "azurerm_postgresql_flexible_server" "public_access_enabled" {
  name                          = "public-access-enabled"
  location                      = var.region
  resource_group_name           = "rg"
  version                       = "18"
  sku_name                      = "GP_Standard_D2ds_v5"
  delegated_subnet_id           = module.network.database_subnet_id
  private_dns_zone_id           = azurerm_private_dns_zone.root.id
  public_network_access_enabled = true
}

# Public network access left to the provider's default: fails (D4 declares it).
resource "azurerm_postgresql_flexible_server" "public_access_unset" {
  name                = "public-access-unset"
  location            = var.region
  resource_group_name = "rg"
  version             = "18"
  sku_name            = "GP_Standard_D2ds_v5"
  delegated_subnet_id = module.network.database_subnet_id
  private_dns_zone_id = azurerm_private_dns_zone.root.id
}
