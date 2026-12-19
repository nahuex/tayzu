# The self-test root of policy TAYZU_ACS_003 (046 task 7.3, design D3, D5;
# N25): SPF, DKIM and DMARC records in the DNS zone, the DMARC policy
# `p=quarantine` or `p=reject`. Read by apps/api/src/infra-email.test.ts only.
# Never applied, never part of infra/.

variable "public_host_name" {
  type    = string
  default = "tayzu.example.test"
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

# The domain's TXT record set: the ownership token ACS hands out and SPF.
resource "azurerm_dns_txt_record" "spf" {
  name                = "mail"
  zone_name           = local.zone
  resource_group_name = "rg"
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
  zone_name           = local.zone
  resource_group_name = "rg"
  ttl                 = 3600
  record              = "selector1-azurecomm-prod-net._domainkey.azurecomm.net"
}

resource "azurerm_dns_cname_record" "dkim2" {
  name                = "selector2-azurecomm-prod-net._domainkey.mail"
  zone_name           = local.zone
  resource_group_name = "rg"
  ttl                 = 3600
  record              = "selector2-azurecomm-prod-net._domainkey.azurecomm.net."
}

resource "azurerm_dns_txt_record" "dmarc_reject" {
  name                = "_dmarc.mail"
  zone_name           = local.zone
  resource_group_name = "rg"
  ttl                 = 3600

  record {
    value = "v=DMARC1; p=reject; adkim=s; aspf=s"
  }
}

resource "azurerm_dns_txt_record" "dmarc_quarantine" {
  name                = "_dmarc"
  zone_name           = local.zone
  resource_group_name = "rg"
  ttl                 = 3600

  record {
    value = "v=DMARC1;p=quarantine"
  }
}

# Records of something else: outside the policy.
resource "azurerm_dns_txt_record" "other_txt" {
  name                = "_dnsauth"
  zone_name           = local.zone
  resource_group_name = "rg"
  ttl                 = 3600

  record {
    value = "a-validation-token"
  }
}

resource "azurerm_dns_cname_record" "other_cname" {
  name                = "www"
  zone_name           = local.zone
  resource_group_name = "rg"
  ttl                 = 3600
  record              = "tayzu.example.test"
}

# ---------------------------------------------------------------------------
# Fail.
# ---------------------------------------------------------------------------

# DMARC that only monitors.
resource "azurerm_dns_txt_record" "dmarc_none" {
  name                = "_dmarc.none"
  zone_name           = local.zone
  resource_group_name = "rg"
  ttl                 = 3600

  record {
    value = "v=DMARC1; p=none; rua=mailto:dmarc@example.test"
  }
}

# DMARC with no policy at all.
resource "azurerm_dns_txt_record" "dmarc_no_policy" {
  name                = "_dmarc.nopolicy"
  zone_name           = local.zone
  resource_group_name = "rg"
  ttl                 = 3600

  record {
    value = "v=DMARC1; rua=mailto:dmarc@example.test"
  }
}

# The policy is not the tag after the version (RFC 7489).
resource "azurerm_dns_txt_record" "dmarc_policy_not_second" {
  name                = "_dmarc.order"
  zone_name           = local.zone
  resource_group_name = "rg"
  ttl                 = 3600

  record {
    value = "v=DMARC1; rua=mailto:dmarc@example.test; p=reject"
  }
}

# A second, weaker DMARC value beside a good one.
resource "azurerm_dns_txt_record" "dmarc_two_values" {
  name                = "_dmarc.two"
  zone_name           = local.zone
  resource_group_name = "rg"
  ttl                 = 3600

  record {
    value = "v=DMARC1; p=reject"
  }

  record {
    value = "v=DMARC1; p=none"
  }
}

# DMARC handed to another zone through a CNAME.
resource "azurerm_dns_cname_record" "dmarc_cname" {
  name                = "_dmarc.cname"
  zone_name           = local.zone
  resource_group_name = "rg"
  ttl                 = 3600
  record              = "_dmarc.elsewhere.example.test"
}

# SPF soft fail.
resource "azurerm_dns_txt_record" "spf_soft_fail" {
  name                = "soft"
  zone_name           = local.zone
  resource_group_name = "rg"
  ttl                 = 3600

  record {
    value = "v=spf1 include:spf.protection.outlook.com ~all"
  }
}

# SPF that lets anyone send.
resource "azurerm_dns_txt_record" "spf_pass_all" {
  name                = "passall"
  zone_name           = local.zone
  resource_group_name = "rg"
  ttl                 = 3600

  record {
    value = "v=spf1 include:spf.protection.outlook.com +all"
  }
}

# SPF without ACS's senders.
resource "azurerm_dns_txt_record" "spf_no_include" {
  name                = "noinclude"
  zone_name           = local.zone
  resource_group_name = "rg"
  ttl                 = 3600

  record {
    value = "v=spf1 -all"
  }
}

# SPF that includes a look-alike host, not ACS's.
resource "azurerm_dns_txt_record" "spf_look_alike" {
  name                = "lookalike"
  zone_name           = local.zone
  resource_group_name = "rg"
  ttl                 = 3600

  record {
    value = "v=spf1 include:spf.protection.outlook.com.example.test -all"
  }
}

# A DKIM selector pointing at another host.
resource "azurerm_dns_cname_record" "dkim_wrong_target" {
  name                = "selector1-azurecomm-prod-net._domainkey.wrong"
  zone_name           = local.zone
  resource_group_name = "rg"
  ttl                 = 3600
  record              = "selector1-azurecomm-prod-net._domainkey.example.test"
}

# The selectors crossed.
resource "azurerm_dns_cname_record" "dkim_crossed" {
  name                = "selector2-azurecomm-prod-net._domainkey.crossed"
  zone_name           = local.zone
  resource_group_name = "rg"
  ttl                 = 3600
  record              = "selector1-azurecomm-prod-net._domainkey.azurecomm.net"
}

# A selector ACS does not sign with.
resource "azurerm_dns_cname_record" "dkim_selector3" {
  name                = "selector3-azurecomm-prod-net._domainkey.mail"
  zone_name           = local.zone
  resource_group_name = "rg"
  ttl                 = 3600
  record              = "selector3-azurecomm-prod-net._domainkey.azurecomm.net"
}
