/**
 * A compliant email setup in HCL text (`046` task 7.3), for the self-tests of the readings
 * of `email-infra.ts`: the readings find nothing wrong in it, and each mutation of it below
 * must be found. It is also the shape the implementer's `infra/` needs (names may differ):
 *
 * - the root builds the ACS name, the dedicated domain (one label under the public host
 *   name) and the sender's username as locals, passes them to `module "email"`, and builds
 *   the containers' `acs_endpoint` and `email_sender_address` from the same locals;
 * - `modules/email` holds, through azapi, the ACS resource, the email service, the domain
 *   and the single sender; the `Tayzu ACS Email Sender` role defined and assignable at the
 *   ACS resource; its assignments to the API's and the warning job's identities (principal
 *   ids from an identities module output) and to the operator group; and the SPF, DKIM and
 *   DMARC records in the zone of the public host name.
 * - the ACS resource, the email service and the domain carry `location = "global"` as the
 *   top-level argument, never in `body` (Q41, Q89).
 * - the ACS resource links the domain only once `workload_secrets_ready` is on, which the
 *   root passes through: `linkedDomains = var.workload_secrets_ready ?
 *   [azapi_resource.domain.id] : []` (Q90: Azure links only a verified domain).
 *
 * Never part of `infra/`.
 */
import { treeFromText, type InfraTree } from './email-infra.js';

export const SAMPLE_ROOT = `
variable "environment" {
  type = string
}

variable "public_host_name" {
  type = string
}

variable "operator_group_object_id" {
  type = string
}

variable "workload_secrets_ready" {
  type    = bool
  default = false
}

data "azurerm_resource_group" "environment" {
  name = "tayzu-\${var.environment}"
}

locals {
  communication_service_name = "tayzu-\${var.environment}-acs"
  email_domain_name          = "mail.\${var.public_host_name}"
  email_sender_username      = "no-reply"
}

module "identities" {
  source = "./modules/identities"
}

module "edge" {
  source = "./modules/edge"

  resource_group_name = data.azurerm_resource_group.environment.name
  public_host_name    = var.public_host_name
}

module "email" {
  source = "./modules/email"

  resource_group_id          = data.azurerm_resource_group.environment.id
  resource_group_name        = data.azurerm_resource_group.environment.name
  communication_service_name = local.communication_service_name
  domain_name                = local.email_domain_name
  sender_username            = local.email_sender_username
  dns_zone_name              = var.public_host_name
  operator_group_object_id   = var.operator_group_object_id
  workload_secrets_ready     = var.workload_secrets_ready
  sender_principal_ids = {
    api             = module.identities.workload_identities["api"].principal_id
    "purge-warning" = module.identities.workload_identities["purge-warning"].principal_id
  }
}

module "containers" {
  source = "./modules/containers"

  acs_endpoint         = "https://\${local.communication_service_name}.europe.communication.azure.com"
  email_sender_address = "\${local.email_sender_username}@\${local.email_domain_name}"
}
`;

export const SAMPLE_IDENTITIES = `
locals {
  workloads = toset(["api", "migrate", "purge", "purge-warning"])
}

resource "azurerm_user_assigned_identity" "workload" {
  for_each = local.workloads
  name     = "tayzu-\${each.key}-id"
}

output "workload_identities" {
  value = {
    for workload, identity in azurerm_user_assigned_identity.workload : workload => {
      id           = identity.id
      client_id    = identity.client_id
      principal_id = identity.principal_id
    }
  }
}
`;

export const SAMPLE_EDGE = `
variable "resource_group_name" {
  type = string
}

variable "public_host_name" {
  type = string
}

resource "azurerm_dns_zone" "public" {
  name                = var.public_host_name
  resource_group_name = var.resource_group_name
}
`;

export const SAMPLE_EMAIL = `
variable "resource_group_id" {
  type = string
}

variable "resource_group_name" {
  type = string
}

variable "communication_service_name" {
  type = string
}

variable "domain_name" {
  type = string
}

variable "sender_username" {
  type = string
}

variable "dns_zone_name" {
  type = string
}

variable "operator_group_object_id" {
  type = string
}

variable "sender_principal_ids" {
  type = map(string)
}

variable "workload_secrets_ready" {
  type = bool
}

resource "azapi_resource" "communication" {
  type      = "Microsoft.Communication/communicationServices@2026-03-18"
  name      = var.communication_service_name
  parent_id = var.resource_group_id
  location  = "global"

  body = {
    properties = {
      dataLocation     = "Europe"
      disableLocalAuth = true
      linkedDomains    = var.workload_secrets_ready ? [azapi_resource.domain.id] : []
    }
  }
}

resource "azapi_resource" "email_service" {
  type      = "Microsoft.Communication/emailServices@2023-04-01"
  name      = "tayzu-email"
  parent_id = var.resource_group_id
  location  = "global"

  body = {
    properties = {
      dataLocation = "Europe"
    }
  }
}

resource "azapi_resource" "domain" {
  type      = "Microsoft.Communication/emailServices/domains@2023-04-01"
  name      = var.domain_name
  parent_id = azapi_resource.email_service.id
  location  = "global"

  body = {
    properties = {
      domainManagement       = "CustomerManaged"
      userEngagementTracking = "Disabled"
    }
  }

  response_export_values = ["properties.verificationRecords"]
}

resource "azapi_resource" "sender" {
  type      = "Microsoft.Communication/emailServices/domains/senderUsernames@2023-04-01"
  name      = var.sender_username
  parent_id = azapi_resource.domain.id

  body = {
    properties = {
      username = var.sender_username
    }
  }
}

resource "azurerm_role_definition" "acs_email_sender" {
  name              = "Tayzu ACS Email Sender"
  scope             = azapi_resource.communication.id
  assignable_scopes = [azapi_resource.communication.id]

  permissions {
    actions = [
      "Microsoft.Communication/CommunicationServices/Read",
      "Microsoft.Communication/CommunicationServices/Write",
      "Microsoft.Communication/EmailServices/write",
    ]
  }
}

resource "azurerm_role_assignment" "acs_email_sender" {
  for_each           = var.sender_principal_ids
  scope              = azapi_resource.communication.id
  role_definition_id = azurerm_role_definition.acs_email_sender.role_definition_resource_id
  principal_id       = each.value
  principal_type     = "ServicePrincipal"
}

resource "azurerm_role_assignment" "operator_acs_email_sender" {
  scope              = azapi_resource.communication.id
  role_definition_id = azurerm_role_definition.acs_email_sender.role_definition_resource_id
  principal_id       = var.operator_group_object_id
  principal_type     = "Group"
}

resource "azurerm_dns_txt_record" "spf" {
  name                = "mail"
  zone_name           = var.dns_zone_name
  resource_group_name = var.resource_group_name
  ttl                 = 3600

  record {
    value = azapi_resource.domain.output.properties.verificationRecords.Domain.value
  }

  record {
    value = "v=spf1 include:spf.protection.outlook.com -all"
  }
}

resource "azurerm_dns_cname_record" "dkim1" {
  name                = "selector1-azurecomm-prod-net._domainkey.mail"
  zone_name           = var.dns_zone_name
  resource_group_name = var.resource_group_name
  ttl                 = 3600
  record              = "selector1-azurecomm-prod-net._domainkey.azurecomm.net"
}

resource "azurerm_dns_cname_record" "dkim2" {
  name                = "selector2-azurecomm-prod-net._domainkey.mail"
  zone_name           = var.dns_zone_name
  resource_group_name = var.resource_group_name
  ttl                 = 3600
  record              = "selector2-azurecomm-prod-net._domainkey.azurecomm.net"
}

resource "azurerm_dns_txt_record" "dmarc" {
  name                = "_dmarc.mail"
  zone_name           = var.dns_zone_name
  resource_group_name = var.resource_group_name
  ttl                 = 3600

  record {
    value = "v=DMARC1; p=reject; adkim=s; aspf=s"
  }
}
`;

export const SAMPLE_CONTAINERS = `
variable "acs_endpoint" {
  type    = string
  default = null
}

variable "email_sender_address" {
  type    = string
  default = null
}
`;

export type SampleFile = 'root' | 'identities' | 'edge' | 'email' | 'containers';

/** One text replacement in one file of the sample; `from` must occur in it. */
export interface SampleEdit {
  readonly file: SampleFile;
  readonly from: string;
  readonly to: string;
}

/** The sample tree, with each edit applied (an edit whose text is absent throws). */
export function sampleTree(edits: readonly SampleEdit[] = []): InfraTree {
  const texts: Record<SampleFile, string> = {
    root: SAMPLE_ROOT,
    identities: SAMPLE_IDENTITIES,
    edge: SAMPLE_EDGE,
    email: SAMPLE_EMAIL,
    containers: SAMPLE_CONTAINERS,
  };
  for (const { file, from, to } of edits) {
    if (!texts[file].includes(from)) {
      throw new Error(`email-infra-sample: the ${file} text has no ${JSON.stringify(from)}`);
    }
    texts[file] = texts[file].replace(from, to);
  }
  return treeFromText(texts.root, {
    './modules/identities': texts.identities,
    './modules/edge': texts.edge,
    './modules/email': texts.email,
    './modules/containers': texts.containers,
  });
}

/** The sample's environments: two, as `infra/environments/`. */
export const SAMPLE_ENVIRONMENTS = [
  { environment: 'sandbox', values: { environment: 'sandbox', workload_secrets_ready: false } },
  {
    environment: 'production',
    values: { environment: 'production', workload_secrets_ready: false },
  },
];
