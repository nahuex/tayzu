# The `identities` module of design D1 (046): the environment's container
# registry, one user-assigned managed identity per workload, every role
# assignment on the registry, the workloads' secret-scoped vault reads and the
# collector's ingestion role on Application Insights (design D5; Q39, Q46,
# Q65, Q75, Q76, Q77). They are in one module because Checkov makes no
# connection across modules (policies TAYZU_ACR_001 to TAYZU_ACR_003,
# TAYZU_ID_002, TAYZU_ID_003). Every invariant-bearing argument is a
# literal or a plain variable, so that the static checks see it (design D2).

# D5: "One user-assigned managed identity per workload"; D19 adds the
# orphan-marker check's (Q101), `004` design D11 the integrations worker's and
# `006` design D1 the workflows worker's.
locals {
  workloads = toset([
    "api",
    "otel-collector",
    "migrate",
    "backfill",
    "reconcile",
    "reversal",
    "purge",
    "purge-warning",
    "rate-limit-prune",
    "orphan-marker-check",
    "integrations-worker",
    "workflows-worker",
  ])

  # D5: "Key Vault Secrets User scoped to each secret it declares". One read
  # per (workload identity, Key Vault secret) pair of infra/workloads.json,
  # its apps and its jobs, each pair once; a secret several workloads declare
  # is one pair, and one read, for each of them. Without the GitHub App there
  # is no worker and the API reads none of the App's secrets (`004` design D2).
  manifest = jsondecode(file("${path.module}/../../workloads.json"))
  secret_reads = merge([
    for name, workload in merge(local.manifest.jobs, local.manifest.apps) : {
      for secret in workload.secrets : "${workload.identity}/${secret.keyVaultSecret}" => {
        workload = workload.identity
        secret   = secret.keyVaultSecret
      } if var.github_app_enabled || !startswith(secret.name, "GITHUB_")
    } if var.github_app_enabled || name != "tayzu-integrations-worker"
  ]...)
}

# Standard with a public endpoint, because GitHub-hosted runners push to it;
# the admin user and anonymous pull off, and no token or scope map, so it
# accepts only Entra tokens (design D5, Q39; policy TAYZU_ACR_001). The
# features the six Premium-only built-in checks ask for are not bought (Q77):
# image integrity rests on digest pinning, the CI image scan and push only by
# the release identity.
resource "azurerm_container_registry" "this" {
  #checkov:skip=CKV_AZURE_139:The public endpoint is by design: GitHub-hosted runners push to the registry, which accepts only Entra tokens (046 design D5, Q39).
  #checkov:skip=CKV_AZURE_233:Zone redundancy is a Premium-only feature and the registry is Standard (046 design D5, Q77).
  #checkov:skip=CKV_AZURE_237:Dedicated data endpoints are a Premium-only feature and the registry is Standard (046 design D5, Q77).
  #checkov:skip=CKV_AZURE_167:The retention policy of untagged manifests is a Premium-only feature and the registry is Standard (046 design D5, Q77).
  #checkov:skip=CKV_AZURE_165:Geo-replication is a Premium-only feature, and the environment has one region (046 design D1, D5; Q77).
  #checkov:skip=CKV_AZURE_164:Content trust is a Premium-only feature and the registry is Standard; image integrity rests on digest pinning (046 design D5, Q77).
  #checkov:skip=CKV_AZURE_166:Quarantine is a Premium-only feature and the registry is Standard; images are scanned in CI (046 design D5, Q77).
  name                          = var.registry_name
  location                      = var.location
  resource_group_name           = var.resource_group_name
  sku                           = "Standard"
  admin_enabled                 = false
  anonymous_pull_enabled        = false
  public_network_access_enabled = true
}

# Each workload's identity, named tayzu-<workload>-id (design D5).
resource "azurerm_user_assigned_identity" "workload" {
  for_each            = local.workloads
  name                = "tayzu-${each.key}-id"
  location            = var.location
  resource_group_name = var.resource_group_name
}

# Pull only through the workloads' managed identities (design D5, Q39;
# policy TAYZU_ACR_003).
resource "azurerm_role_assignment" "acr_pull" {
  for_each             = local.workloads
  scope                = azurerm_container_registry.this.id
  role_definition_name = "AcrPull"
  principal_id         = azurerm_user_assigned_identity.workload[each.key].principal_id
  principal_type       = "ServicePrincipal"
}

# Push only through the pipeline's federated release identity, its one push
# assignment (design D5; Q46, Q75, Q76; policy TAYZU_ACR_002).
resource "azurerm_role_assignment" "acr_push" {
  scope                = azurerm_container_registry.this.id
  role_definition_name = "AcrPush"
  principal_id         = var.release_identity_principal_id
  principal_type       = "ServicePrincipal"
}

# Each workload reads only the secrets it declares, through its own identity:
# Key Vault Secrets User scoped to one secret's versionless id, never to the
# vault (design D4, D5, D8; policy TAYZU_ID_002). Created only once
# workload_secrets_ready is on, after `049` sets the secret values (N10).
resource "azurerm_role_assignment" "secret_read" {
  for_each             = var.workload_secrets_ready ? local.secret_reads : {}
  scope                = "${var.key_vault_id}/secrets/${each.value.secret}"
  role_definition_name = "Key Vault Secrets User"
  principal_id         = azurerm_user_assigned_identity.workload[each.value.workload].principal_id
  principal_type       = "ServicePrincipal"
}

# The collector exports to Application Insights through its own identity:
# Monitoring Metrics Publisher scoped to the Application Insights component
# only, never to the resource group or the subscription (design D5, Q65). A
# narrow role, so policy TAYZU_ID_003 passes it.
resource "azurerm_role_assignment" "collector_ingestion" {
  scope                = var.application_insights_id
  role_definition_name = "Monitoring Metrics Publisher"
  principal_id         = azurerm_user_assigned_identity.workload["otel-collector"].principal_id
  principal_type       = "ServicePrincipal"
}
