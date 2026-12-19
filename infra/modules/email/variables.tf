variable "environment" {
  description = "The environment's name, sandbox or production: the role definition id's derivation (design D1, Q93)."
  type        = string
}

variable "resource_group_id" {
  description = "The id of the environment's resource group, the parent of the ACS resource and the email service (design D5; Q41, Q69)."
  type        = string
}

variable "resource_group_name" {
  description = "The environment's resource group, created by the bootstrap (Q69), which also holds the public host name's DNS zone (design D3)."
  type        = string
}

variable "communication_service_name" {
  description = "The ACS resource's name, tayzu-<environment>-acs from the root, which also builds the workloads' ACS_ENDPOINT from it (design D5, D6). Globally unique: it is the endpoint's host label."
  type        = string
}

variable "email_service_name" {
  description = "The Email Communication Service's name, tayzu-<environment>-email from the root (design D5)."
  type        = string
}

variable "domain_name" {
  description = "The dedicated sending domain, one label under the public host name, from the root (design D3, D5; N25)."
  type        = string
}

variable "domain_label" {
  description = "The sending domain's label under the public host name's zone: the name, relative to the zone, of its SPF, DKIM and DMARC records (design D3, D5; N25)."
  type        = string
}

variable "sender_username" {
  description = "The single sender's username, the local part of the workloads' EMAIL_SENDER_ADDRESS, from the root (design D5, D6; N25)."
  type        = string
}

variable "dns_zone_name" {
  description = "The Azure DNS zone of the public host name, which the edge module declares (design D3): the root's var.public_host_name."
  type        = string
}

variable "operator_group_object_id" {
  description = "Object id of the PIM operator group, which holds the Tayzu ACS Email Sender role for the recover:admin-mfa CLI (design D5; Q72, Q80)."
  type        = string
}

variable "sender_principal_ids" {
  description = "The principal ids of the email-sending workloads' identities, keyed by workload: the API and the warning job, the only workloads that declare ACS_ENDPOINT (design D5)."
  type        = map(string)
}

variable "workload_secrets_ready" {
  description = "Creates the Tayzu ACS Email Sender role's assignments with the apps and jobs that send email, once the secret values are set; false on the first apply (design D5, N10)."
  type        = bool
}
