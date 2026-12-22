/**
 * A compliant email setup in HCL text, for the self-tests of the readings of `email-infra.ts`:
 * the readings find nothing wrong in it, and each mutation of it in the tests must be found.
 * First written for `046` task 7.3 (ACS); rewritten by `050` tasks 4.2 and 4.4 (design D6, D7,
 * D9). It is also the shape the implementer's `infra/` needs (names may differ):
 *
 * - the root builds the dedicated domain `mail.<public host name>` and the sender's username
 *   `no-reply` as locals (`local.email_domain_name`, `local.email_sender_username`), passes the
 *   label to `module "email"`, and builds the containers' `email_sender_address` from the same
 *   locals;
 * - the root declares D9's vendor variables `email_spf_include`, `email_dkim_records` (a map from
 *   selector to `{ type = "CNAME" | "TXT", value }`) and `email_domain_verification_values`, each
 *   with an empty default, and passes them and `workload_secrets_ready` to `module "email"`;
 * - `modules/email` holds only the domain's records in the zone of the public host name (D7):
 *   one TXT record set at the label with the ownership values and the SPF value
 *   `v=spf1 include:<include> -all` (the `-all` a literal), the DKIM records from the map at
 *   `<selector>._domainkey.<label>`, the DMARC record `v=DMARC1; p=reject` as a literal, and a
 *   `terraform_data` whose preconditions fail the plan when `workload_secrets_ready` is on and
 *   the include or every DKIM record is missing, naming the root variable (task 4.5);
 * - no Microsoft.Communication resource, role definition or role assignment.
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

variable "email_spf_include" {
  type    = string
  default = ""
}

variable "email_dkim_records" {
  type = map(object({
    type  = string
    value = string
  }))
  default = {}
}

variable "email_domain_verification_values" {
  type    = list(string)
  default = []
}

data "azurerm_resource_group" "environment" {
  name = "tayzu-\${var.environment}"
}

locals {
  email_domain_label    = "mail"
  email_domain_name     = "\${local.email_domain_label}.\${var.public_host_name}"
  email_sender_username = "no-reply"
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

  resource_group_name        = data.azurerm_resource_group.environment.name
  domain_label               = local.email_domain_label
  dns_zone_name              = var.public_host_name
  spf_include                = var.email_spf_include
  dkim_records               = var.email_dkim_records
  domain_verification_values = var.email_domain_verification_values
  workload_secrets_ready     = var.workload_secrets_ready
}

module "containers" {
  source = "./modules/containers"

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
variable "resource_group_name" {
  type = string
}

variable "domain_label" {
  type = string
}

variable "dns_zone_name" {
  type = string
}

variable "spf_include" {
  type = string
}

variable "dkim_records" {
  type = map(object({
    type  = string
    value = string
  }))
}

variable "domain_verification_values" {
  type = list(string)
}

variable "workload_secrets_ready" {
  type = bool
}

resource "azurerm_dns_txt_record" "spf" {
  name                = var.domain_label
  zone_name           = var.dns_zone_name
  resource_group_name = var.resource_group_name
  ttl                 = 3600

  dynamic "record" {
    for_each = var.domain_verification_values
    content {
      value = record.value
    }
  }

  record {
    value = "v=spf1 include:\${var.spf_include} -all"
  }
}

resource "azurerm_dns_cname_record" "dkim" {
  for_each = { for selector, dkim in var.dkim_records : selector => dkim if dkim.type == "CNAME" }

  name                = "\${each.key}._domainkey.\${var.domain_label}"
  zone_name           = var.dns_zone_name
  resource_group_name = var.resource_group_name
  ttl                 = 3600
  record              = each.value.value
}

resource "azurerm_dns_txt_record" "dkim" {
  for_each = { for selector, dkim in var.dkim_records : selector => dkim if dkim.type == "TXT" }

  name                = "\${each.key}._domainkey.\${var.domain_label}"
  zone_name           = var.dns_zone_name
  resource_group_name = var.resource_group_name
  ttl                 = 3600

  record {
    value = each.value.value
  }
}

resource "azurerm_dns_txt_record" "dmarc" {
  name                = "_dmarc.\${var.domain_label}"
  zone_name           = var.dns_zone_name
  resource_group_name = var.resource_group_name
  ttl                 = 3600

  record {
    value = "v=DMARC1; p=reject"
  }
}

resource "terraform_data" "vendor_values" {
  lifecycle {
    precondition {
      condition     = !var.workload_secrets_ready || var.spf_include != ""
      error_message = "email_spf_include is missing: the relay's SPF include is required once workload_secrets_ready is on."
    }

    precondition {
      condition     = !var.workload_secrets_ready || length(var.dkim_records) > 0
      error_message = "email_dkim_records is missing: at least one DKIM record is required once workload_secrets_ready is on."
    }
  }
}
`;

export const SAMPLE_CONTAINERS = `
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
