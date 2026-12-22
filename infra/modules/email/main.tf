# The `email` module (`046` D1, rewritten by `050` D7): the sending domain's
# SPF, DKIM and DMARC records for the SMTP relay, in the public host name's
# zone. The relay itself is outside Azure, so no Azure resource, role or
# assignment is declared here. The vendor's values are per-environment root
# variables with empty defaults, set in `049`. Every invariant-bearing value
# is a literal or a plain variable, so that the static checks see it (policy
# TAYZU_MAIL_001).

# Record names are relative to the zone. The zone is the edge module's; the
# root makes this module wait for it.

# One TXT record set at the domain: the vendor's optional ownership values
# and the SPF record that authorizes only the relay, with a hard fail (the
# `-all` a literal).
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
    value = "v=spf1 include:${var.spf_include} -all"
  }
}

# The relay's DKIM keys, at `<selector>._domainkey.<label>`: a CNAME when the
# vendor delegates the key, a TXT record when it publishes the key itself.
resource "azurerm_dns_cname_record" "dkim" {
  for_each = { for selector, dkim in var.dkim_records : selector => dkim if dkim.type == "CNAME" }

  name                = "${each.key}._domainkey.${var.domain_label}"
  zone_name           = var.dns_zone_name
  resource_group_name = var.resource_group_name
  ttl                 = 3600
  record              = each.value.value
}

resource "azurerm_dns_txt_record" "dkim" {
  for_each = { for selector, dkim in var.dkim_records : selector => dkim if dkim.type == "TXT" }

  name                = "${each.key}._domainkey.${var.domain_label}"
  zone_name           = var.dns_zone_name
  resource_group_name = var.resource_group_name
  ttl                 = 3600

  record {
    value = each.value.value
  }
}

# DMARC: receivers reject what fails SPF and DKIM alignment (`046` N25, `050`
# Q13).
resource "azurerm_dns_txt_record" "dmarc" {
  name                = "_dmarc.${var.domain_label}"
  zone_name           = var.dns_zone_name
  resource_group_name = var.resource_group_name
  ttl                 = 3600

  record {
    value = "v=DMARC1; p=reject"
  }
}

# Fail closed (`050` D7, task 4.5): once workload_secrets_ready is on, the
# plan stops while the relay's SPF include or every DKIM record is missing.
resource "terraform_data" "vendor_values" {
  lifecycle {
    precondition {
      condition     = !var.workload_secrets_ready || var.spf_include != ""
      error_message = "email_spf_include is missing: the relay's SPF include is required once workload_secrets_ready is on (050 design D7)."
    }

    precondition {
      condition     = !var.workload_secrets_ready || length(var.dkim_records) > 0
      error_message = "email_dkim_records is missing: at least one DKIM record is required once workload_secrets_ready is on (050 design D7)."
    }
  }
}
