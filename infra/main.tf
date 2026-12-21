# The root of design D1 (046): one root for every environment, its inputs in
# environments/<env>.tfvars.json. The module calls of groups 4 to 8 follow.

# No credentials here: the deployment workflow signs in through OIDC with the
# ARM_* environment variables (design D9, Q46).
provider "azurerm" {
  features {}
}

provider "azapi" {}

# The environment's resource group, the scope of the plan and apply identities
# (design D5) and of every resource of the environment except the
# subscription-level ones (design D16). The bootstrap creates it, named
# `tayzu-<environment>` in the environment's region, with its role assignments
# and a CanNotDelete lock (Q69); this root only reads it, and never creates or
# deletes it. Every resource takes its location from var.region, never from
# this data source (design D1; policy TAYZU_NET_006).
data "azurerm_resource_group" "environment" {
  name = "tayzu-${var.environment}"
}

# The VNET, its subnets and the NSGs (design D4, D17; Q70).
module "network" {
  source = "./modules/network"

  location            = var.region
  resource_group_name = data.azurerm_resource_group.environment.name
}

# The Key Vault's name and URI. The vault's name must be globally unique
# across Azure; `049` confirms that it is free. The containers module takes
# the URI from here, not from module.vault: Checkov stops rendering the
# containers module's outputs, which the edge policies read
# (TAYZU_EDGE_002, TAYZU_EDGE_006), once that module depends on module.vault.
# The identities module, which the containers module reads, builds the
# vault's id from the name here for the same reason.
#
# The Application Insights component's name: task 8.1's monitoring module
# names the component with this same local, and the identities module builds
# the component's id from it, for the same reason as the vault's id (design
# D5, Q65).
#
# The Log Analytics workspace's name: the monitoring module names the
# workspace with this local, and the root builds the workspace's id from it
# in the edge, containers, database and vault module calls, which each send
# their target's logs there through a diagnostic setting (design D10; Q45,
# Q56; policy TAYZU_MON_003), and in the subscription module call, whose
# diagnostic setting sends the Activity Log there (design D10, D16; Q45;
# policy TAYZU_SUB_002). The id is built in each call, not in a local,
# for the same Checkov rendering reason as the vault's id.
#
# The database server's name: the database module names the server with this
# local, and the alerts module builds the database metric alerts' scope from
# it (design D11).
locals {
  vault_name                = "tayzu-${var.environment}-kv"
  vault_uri                 = "https://${local.vault_name}.vault.azure.net/"
  application_insights_name = "tayzu-${var.environment}-appi"
  workspace_name            = "tayzu-${var.environment}-log"
  database_server_name      = "tayzu-${var.environment}-postgres"
}

# The email setup's names (design D5, D6; N25): the ACS resource, the email
# service, the dedicated sending domain (one label under the public host
# name, so its records live in the edge module's zone) and the single
# sender's username. The containers module builds ACS_ENDPOINT and
# EMAIL_SENDER_ADDRESS from these locals, not from module.email outputs, for
# the same Checkov rendering reason as the vault URI. The ACS resource's name
# is its endpoint's host label and must be globally unique across Azure;
# `049` confirms that it is free and that the endpoint's geography label is
# `europe` (data location Europe, Q3).
locals {
  communication_service_name = "tayzu-${var.environment}-acs"
  email_service_name         = "tayzu-${var.environment}-email"
  email_domain_label         = "mail"
  email_domain_name          = "${local.email_domain_label}.${var.public_host_name}"
  email_sender_username      = "no-reply"
  acs_endpoint               = "https://${local.communication_service_name}.europe.communication.azure.com"
  email_sender_address       = "${local.email_sender_username}@${local.email_domain_name}"
}

# The internal Container Apps environment, its apps and its jobs, each job
# under its own identity (design D3, D5, D6; Q25).
module "containers" {
  source = "./modules/containers"

  location                 = var.region
  resource_group_name      = data.azurerm_resource_group.environment.name
  environment              = var.environment
  infrastructure_subnet_id = module.network.container_apps_subnet_id
  workload_secrets_ready   = var.workload_secrets_ready
  workload_identities      = module.identities.workload_identities
  registry_login_server    = module.identities.registry_login_server
  vault_uri                = local.vault_uri

  # The email workloads' ACS_ENDPOINT and EMAIL_SENDER_ADDRESS, from the email
  # locals above (design D5, D6).
  acs_endpoint         = local.acs_endpoint
  email_sender_address = local.email_sender_address

  # The API's configuration (design D3, D6; Q18, Q25).
  public_host_name            = var.public_host_name
  infrastructure_subnet_cidr  = module.network.container_apps_subnet_cidr
  visma_connect_discovery_url = var.visma_connect_discovery_url
  visma_connect_client_id     = var.visma_connect_client_id
  mount_identity_routes       = var.mount_identity_routes

  # The purge job's switch, per environment (design D6, H2; Q87).
  purge_job_enabled = var.purge_job_enabled

  # The maintenance workflow's federated identity: the containers module
  # gives it the job-start role at the three maintenance jobs, its only role
  # (design D5, C4 item 4; Q75, Q76).
  maintenance_identity_principal_id = var.maintenance_identity_principal_id

  # The pipeline's federated release identity: the containers module gives it
  # the release role at the apps and jobs and the migration starter role at
  # tayzu-migrate; its AcrPush stays the identities module's (design D5, D9;
  # Q46, Q76, Q91).
  release_identity_principal_id = var.release_identity_principal_id

  # The API's replica ceiling, per environment (design D1, D6; Q33).
  api_max_replicas = var.api_max_replicas

  # The workloads' first images, by digest, from the deployment workflow; the
  # application image serves the API and every job (design D9; Q116).
  api_image            = var.application_image
  job_image            = var.application_image
  cerbos_image         = var.cerbos_image
  otel_collector_image = var.otel_collector_image

  # The workspace the environment's diagnostic setting sends to, built from
  # local.workspace_name (design D10; Q41, Q45; policy TAYZU_MON_003).
  log_analytics_workspace_id = "${data.azurerm_resource_group.environment.id}/providers/Microsoft.OperationalInsights/workspaces/${local.workspace_name}"

  # The orphan-marker check's ORPHAN_CHECK_WORKSPACE_ID: the workspace's
  # customer id, not its resource id, the one module.monitoring output a
  # module reads (see module "monitoring" below; design D19; Q96, Q101).
  orphan_check_workspace_id = module.monitoring.workspace_customer_id

  # The diagnostic setting waits for the workspace on the first apply.
  depends_on = [module.monitoring]
}

# Front Door Premium, the WAF, the custom domain and its DNS zone: the
# environment's only public endpoint (design D3; Q25, Q34, N7).
module "edge" {
  source = "./modules/edge"

  location                    = var.region
  resource_group_name         = data.azurerm_resource_group.environment.name
  environment_id              = module.containers.environment_id
  environment_default_domain  = module.containers.environment_default_domain
  public_host_name            = var.public_host_name
  global_rate_limit_threshold = var.waf_global_rate_limit_threshold
  assets_rate_limit_threshold = var.waf_assets_rate_limit_threshold

  # The workspace Front Door's diagnostic setting sends to, built from
  # local.workspace_name (design D10; Q45, Q56; policy TAYZU_MON_003).
  log_analytics_workspace_id = "${data.azurerm_resource_group.environment.id}/providers/Microsoft.OperationalInsights/workspaces/${local.workspace_name}"

  # The diagnostic setting waits for the workspace on the first apply.
  depends_on = [module.monitoring]
}

# The PostgreSQL Flexible Server, its parameters and its Entra administrator
# (design D4; Q7, Q41, Q45, Q53, Q72).
module "database" {
  source = "./modules/database"

  location                  = var.region
  resource_group_name       = data.azurerm_resource_group.environment.name
  server_name               = local.database_server_name
  delegated_subnet_id       = module.network.database_subnet_id
  virtual_network_id        = module.network.virtual_network_id
  high_availability_enabled = var.database_high_availability_enabled
  operator_group_object_id  = var.operator_group_object_id
  administrator_password    = var.database_administrator_password

  # The workspace the server's diagnostic setting sends to, built from
  # local.workspace_name (design D4, D10; Q45; policy TAYZU_MON_003).
  log_analytics_workspace_id = "${data.azurerm_resource_group.environment.id}/providers/Microsoft.OperationalInsights/workspaces/${local.workspace_name}"

  # The diagnostic setting waits for the workspace on the first apply.
  depends_on = [module.monitoring]
}

# The Key Vault, its private endpoint and its private DNS zone (design D4; Q8).
module "vault" {
  source = "./modules/vault"

  location                   = var.region
  resource_group_name        = data.azurerm_resource_group.environment.name
  vault_name                 = local.vault_name
  private_endpoint_subnet_id = module.network.private_endpoints_subnet_id
  virtual_network_id         = module.network.virtual_network_id

  # The workspace the vault's diagnostic setting sends to, built from
  # local.workspace_name (design D10; Q45; policy TAYZU_MON_003).
  log_analytics_workspace_id = "${data.azurerm_resource_group.environment.id}/providers/Microsoft.OperationalInsights/workspaces/${local.workspace_name}"

  # The diagnostic setting waits for the workspace on the first apply.
  depends_on = [module.monitoring]
}

# The Log Analytics workspace, 365 days with local authentication off, its
# security tables at 365 days interactive and 730 in total from
# infra/retention.json, and the workspace-based Application Insights
# component through azapi with local authentication off and no key-bearing
# export (design D2, D8, D10; Q38, Q41, Q45, Q56, Q65; policies TAYZU_MON_001,
# TAYZU_MON_002 and TAYZU_NET_006). The component is named by
# local.application_insights_name, from which the identities module builds
# its id. The module also defines the Tayzu Orphan Marker Reader role at the
# workspace and assigns it to the orphan-marker check's identity, behind
# workload_secrets_ready (design D19; Q93, Q96, Q101; policy TAYZU_ID_006).
# No other module reads a module.monitoring output, for the Checkov
# rendering reason of the locals above, with one exception: the containers
# module reads workspace_customer_id, the workspace's customer id, for the
# orphan-marker check's ORPHAN_CHECK_WORKSPACE_ID (design D19; Q96, Q101). It
# is an environment variable's value, not an invariant a policy checks, and a
# root data "azurerm_log_analytics_workspace" would put the workspace's shared
# keys in the state (Q41). The workspace is named by
# local.workspace_name, from which the root builds the workspace id it hands
# the edge, containers, database and vault modules, whose diagnostic settings
# live beside their targets (task 8.2, design D10; policy TAYZU_MON_003).
module "monitoring" {
  source = "./modules/monitoring"

  location                  = var.region
  resource_group_name       = data.azurerm_resource_group.environment.name
  resource_group_id         = data.azurerm_resource_group.environment.id
  workspace_name            = local.workspace_name
  application_insights_name = local.application_insights_name
  environment               = var.environment
  workload_secrets_ready    = var.workload_secrets_ready
  orphan_check_principal_id = module.identities.workload_identities["orphan-marker-check"].principal_id
}

# The subscription-level resources, the only ones outside the environment's
# resource group (design D16): the Activity Log export of the Administrative,
# Security, Policy and Alert categories to the workspace, behind
# var.activity_log_export_enabled (design D10; Q35, Q45; policy
# TAYZU_SUB_002).
module "subscription" {
  source = "./modules/subscription"

  environment                 = var.environment
  activity_log_export_enabled = var.activity_log_export_enabled
  defender_plans_enabled      = var.defender_plans_enabled

  # The workspace the Activity Log's diagnostic setting sends to, built from
  # local.workspace_name (design D10; Q45), for the same Checkov rendering
  # reason as the other modules' workspace ids.
  log_analytics_workspace_id = "${data.azurerm_resource_group.environment.id}/providers/Microsoft.OperationalInsights/workspaces/${local.workspace_name}"

  # The diagnostic setting waits for the workspace on the first apply.
  depends_on = [module.monitoring]
}

# The registry, the workloads' managed identities, every role assignment on
# the registry and the workloads' secret-scoped vault reads (design D5; Q39,
# Q46, Q75, Q76, Q77; N10) and the collector's Monitoring Metrics Publisher
# assignment (Q65). The registry's name must be globally unique across Azure;
# `049` confirms that it is free. The vault's id is built from
# local.vault_name, not read from module.vault, and the Application Insights
# component's id from local.application_insights_name, not read from a
# module.monitoring output, both for the same Checkov rendering reason (see
# the locals above).
module "identities" {
  source = "./modules/identities"

  location                          = var.region
  resource_group_name               = data.azurerm_resource_group.environment.name
  registry_name                     = "tayzu${var.environment}acr"
  release_identity_principal_id     = var.release_identity_principal_id
  maintenance_identity_principal_id = var.maintenance_identity_principal_id
  workload_secrets_ready            = var.workload_secrets_ready
  key_vault_id                      = "${data.azurerm_resource_group.environment.id}/providers/Microsoft.KeyVault/vaults/${local.vault_name}"
  application_insights_id           = "${data.azurerm_resource_group.environment.id}/providers/Microsoft.Insights/components/${local.application_insights_name}"
}

# The operator path: Cloud Shell with VNET isolation, its network profile,
# relay and storage account, and their role assignments (design D17; Q47,
# Q78 to Q82). The relay's and the storage account's names must be globally
# unique across Azure; `049` confirms that they are free.
module "operator" {
  source = "./modules/operator"

  location                               = var.region
  resource_group_name                    = data.azurerm_resource_group.environment.name
  resource_group_id                      = data.azurerm_resource_group.environment.id
  relay_namespace_name                   = "tayzu-${var.environment}-shell-relay"
  storage_account_name                   = "tayzu${var.environment}shell"
  cloud_shell_subnet_id                  = module.network.cloud_shell_subnet_id
  private_endpoint_subnet_id             = module.network.private_endpoints_subnet_id
  virtual_network_id                     = module.network.virtual_network_id
  operator_group_object_id               = var.operator_group_object_id
  container_instance_principal_object_id = var.container_instance_principal_object_id
}

# Azure Communication Services, its email service, the dedicated domain and
# the single sender, the Tayzu ACS Email Sender role assigned to the API's
# and the warning job's identities and to the operator group, and the
# domain's SPF, DKIM and DMARC records in the public host name's zone (design
# D3, D5; Q3, Q41, Q55, Q80, Q89; N25). The records name the zone by the
# root's var.public_host_name, the edge module's zone name, so the module
# waits for the edge module rather than reading its outputs.
module "email" {
  source = "./modules/email"

  environment                = var.environment
  resource_group_id          = data.azurerm_resource_group.environment.id
  resource_group_name        = data.azurerm_resource_group.environment.name
  communication_service_name = local.communication_service_name
  email_service_name         = local.email_service_name
  domain_name                = local.email_domain_name
  domain_label               = local.email_domain_label
  sender_username            = local.email_sender_username
  dns_zone_name              = var.public_host_name
  operator_group_object_id   = var.operator_group_object_id
  workload_secrets_ready     = var.workload_secrets_ready
  sender_principal_ids = {
    api             = module.identities.workload_identities["api"].principal_id
    "purge-warning" = module.identities.workload_identities["purge-warning"].principal_id
  }

  depends_on = [module.edge]
}

# The action group's name: the alerts module names the group with this local,
# and the root builds the group's id from it in the budget module call, for
# the same Checkov rendering reason as the vault's id (design D11; Q11, Q13;
# policy TAYZU_MON_006).
locals {
  action_group_name = "tayzu-${var.environment}-alerts"
}

# The environment's one action group, emailing the owner and the Visma GSOC
# channel, and every alert rule of infra/alerts/alerts.json, each notifying
# that group (design D11; Q13, Q32, Q44, Q98; policies TAYZU_MON_004 and
# TAYZU_MON_005). A rule that reads an app or a job exists only with
# workload_secrets_ready on (Q104, N10).
module "alerts" {
  source = "./modules/alerts"

  environment            = var.environment
  location               = var.region
  resource_group_name    = data.azurerm_resource_group.environment.name
  resource_group_id      = data.azurerm_resource_group.environment.id
  action_group_name      = local.action_group_name
  workload_secrets_ready = var.workload_secrets_ready

  # The two receivers' addresses, never committed (design D1, N5).
  owner_email = var.alert_owner_email
  gsoc_email  = var.alert_gsoc_email

  # The workspace the scheduled query rules read, built from
  # local.workspace_name (design D10, D11).
  log_analytics_workspace_id = "${data.azurerm_resource_group.environment.id}/providers/Microsoft.OperationalInsights/workspaces/${local.workspace_name}"

  # The metric alerts' targets that the manifest does not name, by namespace:
  # names, not module outputs, for the same Checkov rendering reason as the
  # vault's id. The Front Door profile's name is the edge module's.
  metric_target_names = {
    "Microsoft.DBforPostgreSQL/flexibleServers" = local.database_server_name
    "Microsoft.KeyVault/vaults"                 = local.vault_name
    "Microsoft.Cdn/profiles"                    = "tayzu-edge"
  }

  # The scheduled query rules wait for the workspace on the first apply.
  depends_on = [module.monitoring]
}

# The subscription's monthly budget, notifying the action group at 50, 80 and
# 100 % actual and 100 % forecast (design D11, D16; Q11; policy
# TAYZU_MON_006). The amount is never committed (N5).
module "budget" {
  source = "./modules/budget"

  environment     = var.environment
  amount          = var.monthly_budget_amount
  action_group_id = "${data.azurerm_resource_group.environment.id}/providers/Microsoft.Insights/actionGroups/${local.action_group_name}"

  # The budget's contact group exists before the budget on the first apply.
  depends_on = [module.alerts]
}
