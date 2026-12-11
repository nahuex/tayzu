# The identities module of the TAYZU_ACR_001 self-test root: the registry as
# the real root declares it (046 design D5; Q39, Q77). Read by
# apps/api/src/infra-registry.test.ts only; never applied, never part of
# infra/.

variable "registry_name" {
  type = string
}

resource "azurerm_container_registry" "this" {
  #checkov:skip=CKV_AZURE_139:Fixture: the public endpoint of Q39.
  #checkov:skip=CKV_AZURE_233:Fixture: zone redundancy is Premium only (Q77).
  #checkov:skip=CKV_AZURE_237:Fixture: dedicated data endpoints are Premium only (Q77).
  #checkov:skip=CKV_AZURE_167:Fixture: the retention of untagged manifests is Premium only (Q77).
  #checkov:skip=CKV_AZURE_165:Fixture: geo-replication is Premium only (Q77).
  #checkov:skip=CKV_AZURE_164:Fixture: content trust is Premium only (Q77).
  #checkov:skip=CKV_AZURE_166:Fixture: quarantine is Premium only (Q77).
  name                          = var.registry_name
  resource_group_name           = "rg"
  location                      = "northeurope"
  sku                           = "Standard"
  admin_enabled                 = false
  anonymous_pull_enabled        = false
  public_network_access_enabled = true
}
