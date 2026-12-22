variable "resource_group_name" {
  description = "The environment's resource group, created by the bootstrap (Q69), which also holds the public host name's DNS zone (design D3)."
  type        = string
}

variable "domain_label" {
  description = "The sending domain's label under the public host name's zone: the name, relative to the zone, of its SPF, DKIM and DMARC records (`050` D7; N25)."
  type        = string
}

variable "dns_zone_name" {
  description = "The Azure DNS zone of the public host name, which the edge module declares (design D3): the root's var.public_host_name."
  type        = string
}

variable "spf_include" {
  description = "The relay vendor's SPF include domain, from the root's email_spf_include (`050` D7, D9). Empty until `049` sets it."
  type        = string
}

variable "dkim_records" {
  description = "The relay vendor's DKIM records, from the root's email_dkim_records: a map from selector to its record type (CNAME or TXT) and value (`050` D7, D9)."
  type = map(object({
    type  = string
    value = string
  }))
}

variable "domain_verification_values" {
  description = "The relay vendor's optional domain-ownership TXT values, from the root's email_domain_verification_values (`050` D7, D9)."
  type        = list(string)
}

variable "workload_secrets_ready" {
  description = "Once on, the plan fails while the SPF include or every DKIM record is missing (`050` D7, task 4.5)."
  type        = bool
}
