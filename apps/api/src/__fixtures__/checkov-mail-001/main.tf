# The self-test root of policy TAYZU_MAIL_001 (050 task 4.4, design D7): the
# sending domain's SPF ends in -all, its DKIM records sit under
# _domainkey.mail with a key or a target, and DMARC is p=reject. Read by
# apps/api/src/infra-email.test.ts only. Never applied, never part of infra/.

variable "public_host_name" {
  type    = string
  default = "tayzu.example.test"
}

variable "workload_secrets_ready" {
  type    = bool
  default = false
}

variable "spf_include" {
  type    = string
  default = "spf.relay.example.test"
}

resource "azurerm_dns_zone" "public" {
  name                = var.public_host_name
  resource_group_name = "rg"
}

locals {
  zone = azurerm_dns_zone.public.name
}

# ---------------------------------------------------------------------------
# Pass.
# ---------------------------------------------------------------------------

# The label's TXT record set: an ownership value and SPF with a literal -all.
resource "azurerm_dns_txt_record" "spf" {
  name                = "mail"
  zone_name           = local.zone
  resource_group_name = "rg"
  ttl                 = 3600

  record {
    value = "relay-verification=probe"
  }

  record {
    value = "v=spf1 include:${var.spf_include} -all"
  }
}

resource "azurerm_dns_txt_record" "dmarc" {
  name                = "_dmarc.mail"
  zone_name           = local.zone
  resource_group_name = "rg"
  ttl                 = 3600

  record {
    value = "v=DMARC1; p=reject"
  }
}

resource "azurerm_dns_txt_record" "dmarc_with_tags" {
  name                = "_dmarc.mail"
  zone_name           = local.zone
  resource_group_name = "rg"
  ttl                 = 3600

  record {
    value = "v=DMARC1; p=reject; adkim=s; aspf=s"
  }
}

resource "azurerm_dns_cname_record" "dkim_cname" {
  name                = "relay1._domainkey.mail"
  zone_name           = local.zone
  resource_group_name = "rg"
  ttl                 = 3600
  record              = "relay1.dkim.relay.example.test"
}

resource "azurerm_dns_txt_record" "dkim_txt" {
  name                = "relay2._domainkey.mail"
  zone_name           = local.zone
  resource_group_name = "rg"
  ttl                 = 3600

  record {
    value = "v=DKIM1; k=rsa; p=probekey"
  }
}

# A record outside the policy: no SPF, DKIM or DMARC name or value.
resource "azurerm_dns_txt_record" "unrelated" {
  name                = "www"
  zone_name           = local.zone
  resource_group_name = "rg"
  ttl                 = 3600

  record {
    value = "hello"
  }
}

# ---------------------------------------------------------------------------
# Fail.
# ---------------------------------------------------------------------------

resource "azurerm_dns_txt_record" "dmarc_quarantine" {
  name                = "_dmarc.mail"
  zone_name           = local.zone
  resource_group_name = "rg"
  ttl                 = 3600

  record {
    value = "v=DMARC1; p=quarantine"
  }
}

resource "azurerm_dns_txt_record" "dmarc_none" {
  name                = "_dmarc.mail"
  zone_name           = local.zone
  resource_group_name = "rg"
  ttl                 = 3600

  record {
    value = "v=DMARC1; p=none"
  }
}

resource "azurerm_dns_txt_record" "dmarc_second_value" {
  name                = "_dmarc.mail"
  zone_name           = local.zone
  resource_group_name = "rg"
  ttl                 = 3600

  record {
    value = "v=DMARC1; p=reject"
  }

  record {
    value = "v=DMARC1; p=quarantine"
  }
}

resource "azurerm_dns_cname_record" "dmarc_cname" {
  name                = "_dmarc.mail"
  zone_name           = local.zone
  resource_group_name = "rg"
  ttl                 = 3600
  record              = "dmarc.relay.example.test"
}

resource "azurerm_dns_txt_record" "spf_softfail" {
  name                = "mail"
  zone_name           = local.zone
  resource_group_name = "rg"
  ttl                 = 3600

  record {
    value = "v=spf1 include:spf.relay.example.test ~all"
  }
}

resource "azurerm_dns_txt_record" "spf_no_all" {
  name                = "mail"
  zone_name           = local.zone
  resource_group_name = "rg"
  ttl                 = 3600

  record {
    value = "v=spf1 include:spf.relay.example.test"
  }
}

resource "azurerm_dns_txt_record" "dkim_txt_no_key" {
  name                = "relay2._domainkey.mail"
  zone_name           = local.zone
  resource_group_name = "rg"
  ttl                 = 3600

  record {
    value = "v=DKIM1; k=rsa; p="
  }
}

resource "azurerm_dns_cname_record" "dkim_cname_no_target" {
  name                = "relay1._domainkey.mail"
  zone_name           = local.zone
  resource_group_name = "rg"
  ttl                 = 3600
  record              = ""
}

resource "azurerm_dns_cname_record" "dkim_outside_label" {
  name                = "relay1._domainkey.other"
  zone_name           = local.zone
  resource_group_name = "rg"
  ttl                 = 3600
  record              = "relay1.dkim.relay.example.test"
}

resource "azurerm_dns_txt_record" "dkim_at_domainkey" {
  name                = "_domainkey.mail"
  zone_name           = local.zone
  resource_group_name = "rg"
  ttl                 = 3600

  record {
    value = "v=DKIM1; k=rsa; p=probekey"
  }
}
