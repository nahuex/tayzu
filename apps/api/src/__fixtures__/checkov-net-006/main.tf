# The self-test root of policy TAYZU_NET_006 (046 task 4.3, design D1): every
# resource that has a location takes it from the root's region variable. Read
# by apps/api/src/infra-network.test.ts only; never applied, never part of infra/.

variable "region" {
  type = string
}

# Takes its location from the root's region variable: passes.
resource "azurerm_resource_group" "from_region" {
  name     = "rg-from-region"
  location = var.region
}

# A literal region that is not the environment's: fails.
resource "azurerm_resource_group" "literal_other" {
  name     = "rg-literal-other"
  location = "westeurope"
}

# A literal that happens to equal the allowed region: it does not take its
# location from the variable, so the follow-the-variable run flags it.
resource "azurerm_resource_group" "literal_allowed" {
  name     = "rg-literal-allowed"
  location = "northeurope"
}

# A location in a nested private_link block (azurerm_cdn_frontdoor_origin has
# no top-level location) taken from the root's region variable: passes.
resource "azurerm_cdn_frontdoor_origin" "private_link_from_region" {
  name                           = "origin-private-link-from-region"
  cdn_frontdoor_origin_group_id  = "origin-group"
  host_name                      = "api.example.test"
  certificate_name_check_enabled = true

  private_link {
    target_type            = "managedEnvironments"
    private_link_target_id = "environment"
    location               = var.region
  }
}

# A literal region in a nested private_link block that is not the
# environment's: fails.
resource "azurerm_cdn_frontdoor_origin" "private_link_literal_other" {
  name                           = "origin-private-link-literal-other"
  cdn_frontdoor_origin_group_id  = "origin-group"
  host_name                      = "api.example.test"
  certificate_name_check_enabled = true

  private_link {
    target_type            = "managedEnvironments"
    private_link_target_id = "environment"
    location               = "westeurope"
  }
}

# No location at all: outside the policy's scope, never a failure.
resource "azurerm_subnet" "no_location" {
  name                 = "snet-no-location"
  resource_group_name  = "rg-from-region"
  virtual_network_name = "vnet"
  address_prefixes     = ["10.0.0.0/24"]
}

# Resolved decision Q89 (046 task 7.3): a top-level location = "global" passes
# only on an azapi_resource of one of the four global Communication types,
# with or without an @<api-version> suffix.
resource "azapi_resource" "global_communication_service" {
  type      = "Microsoft.Communication/communicationServices@2026-03-18"
  name      = "acs-global"
  parent_id = "resource-group"
  location  = "global"
}

resource "azapi_resource" "global_email_service" {
  type      = "Microsoft.Communication/emailServices@2023-04-01"
  name      = "email-global"
  parent_id = "resource-group"
  location  = "global"
}

resource "azapi_resource" "global_email_domain" {
  type      = "Microsoft.Communication/emailServices/domains@2023-04-01"
  name      = "mail.example.test"
  parent_id = "email-service"
  location  = "global"
}

resource "azapi_resource" "global_sender_username" {
  type      = "Microsoft.Communication/emailServices/domains/senderUsernames"
  name      = "no-reply"
  parent_id = "email-domain"
  location  = "global"
}

# "global" on an azapi_resource of another type: fails.
resource "azapi_resource" "global_storage_account" {
  type      = "Microsoft.Storage/storageAccounts@2023-05-01"
  name      = "stglobal"
  parent_id = "resource-group"
  location  = "global"
}

# "global" on another type that Azure does deploy globally: fails all the same.
resource "azapi_resource" "global_dns_zone" {
  type      = "Microsoft.Network/dnsZones@2018-05-01"
  name      = "example.test"
  parent_id = "resource-group"
  location  = "global"
}

# A Communication type longer than the four (a domain's suppression list): fails.
resource "azapi_resource" "global_suppression_list" {
  type      = "Microsoft.Communication/emailServices/domains/suppressionLists@2024-09-01-preview"
  name      = "suppression"
  parent_id = "email-domain"
  location  = "global"
}

# A Communication type in another casing than Azure documents: fails.
resource "azapi_resource" "global_communication_other_case" {
  type      = "microsoft.communication/CommunicationServices@2026-03-18"
  name      = "acs-other-case"
  parent_id = "resource-group"
  location  = "global"
}

# "global" on an azurerm resource: fails, even one that names a Communication
# type in an argument.
resource "azurerm_resource_group" "global_azurerm" {
  name     = "rg-global"
  location = "global"
}

resource "azurerm_resource_group" "global_azurerm_named_type" {
  name     = "rg-global-named-type"
  type     = "Microsoft.Communication/communicationServices@2026-03-18"
  location = "global"
}

# A Communication type with a location that is neither global nor the region: fails.
resource "azapi_resource" "communication_service_westeurope" {
  type      = "Microsoft.Communication/communicationServices@2026-03-18"
  name      = "acs-westeurope"
  parent_id = "resource-group"
  location  = "westeurope"
}

# The root passes its region down; the module uses var.location.
module "regional" {
  source   = "./modules/regional"
  location = var.region
}
