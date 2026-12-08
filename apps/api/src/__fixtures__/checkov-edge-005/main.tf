# The self-test root of policy TAYZU_EDGE_005 (046 task 4.5, design D3; Q5):
# the custom domain has a Front Door managed certificate and minimum TLS 1.2,
# its Azure DNS zone, its `_dnsauth` validation record, and a record that
# routes it to the endpoint. Host names here are fixture values; infra/ takes
# the real one from a required variable (design D1). Read by
# apps/api/src/infra-edge.test.ts only; never applied, never part of infra/.

locals {
  profile_id = "/subscriptions/0/resourceGroups/rg/providers/Microsoft.Cdn/profiles/afd"
}

resource "azurerm_dns_zone" "public" {
  name                = "tayzu.example.org"
  resource_group_name = "rg"
}

data "azurerm_dns_zone" "bootstrap" {
  name                = "bootstrap.example.org"
  resource_group_name = "rg"
}

# A managed certificate, TLS 1.2 minimum, in the zone, with its validation
# record: passes.
resource "azurerm_cdn_frontdoor_custom_domain" "managed" {
  name                     = "managed"
  cdn_frontdoor_profile_id = local.profile_id
  dns_zone_id              = azurerm_dns_zone.public.id
  host_name                = "app.tayzu.example.org"

  tls {
    certificate_type = "ManagedCertificate"
    minimum_version  = "TLS12"
  }
}

resource "azurerm_dns_txt_record" "managed_validation" {
  name                = "_dnsauth.app"
  zone_name           = azurerm_dns_zone.public.name
  resource_group_name = "rg"
  ttl                 = 3600

  record {
    value = azurerm_cdn_frontdoor_custom_domain.managed.validation_token
  }
}

# The same in a zone read through a data source, not declared by this root:
# fails (design D3: the root declares the zone and the human delegates it).
resource "azurerm_cdn_frontdoor_custom_domain" "data_zone" {
  name                     = "data-zone"
  cdn_frontdoor_profile_id = local.profile_id
  dns_zone_id              = data.azurerm_dns_zone.bootstrap.id
  host_name                = "app.bootstrap.example.org"

  tls {
    certificate_type = "ManagedCertificate"
    minimum_version  = "TLS12"
  }
}

resource "azurerm_dns_txt_record" "data_zone_validation" {
  name                = "_dnsauth.app"
  zone_name           = data.azurerm_dns_zone.bootstrap.name
  resource_group_name = "rg"
  ttl                 = 3600

  record {
    value = azurerm_cdn_frontdoor_custom_domain.data_zone.validation_token
  }
}

# A customer certificate: fails.
resource "azurerm_cdn_frontdoor_custom_domain" "customer_certificate" {
  name                     = "customer-certificate"
  cdn_frontdoor_profile_id = local.profile_id
  dns_zone_id              = azurerm_dns_zone.public.id
  host_name                = "customer.tayzu.example.org"

  tls {
    certificate_type        = "CustomerCertificate"
    cdn_frontdoor_secret_id = "/subscriptions/0/resourceGroups/rg/providers/Microsoft.Cdn/profiles/afd/secrets/certificate"
    minimum_version         = "TLS12"
  }
}

resource "azurerm_dns_txt_record" "customer_certificate_validation" {
  name                = "_dnsauth.customer"
  zone_name           = azurerm_dns_zone.public.name
  resource_group_name = "rg"
  ttl                 = 3600

  record {
    value = azurerm_cdn_frontdoor_custom_domain.customer_certificate.validation_token
  }
}

# The minimum TLS version left to the provider's default: fails (D2:
# declared).
resource "azurerm_cdn_frontdoor_custom_domain" "tls_default" {
  name                     = "tls-default"
  cdn_frontdoor_profile_id = local.profile_id
  dns_zone_id              = azurerm_dns_zone.public.id
  host_name                = "tls-default.tayzu.example.org"

  tls {
    certificate_type = "ManagedCertificate"
  }
}

resource "azurerm_dns_txt_record" "tls_default_validation" {
  name                = "_dnsauth.tls-default"
  zone_name           = azurerm_dns_zone.public.name
  resource_group_name = "rg"
  ttl                 = 3600

  record {
    value = azurerm_cdn_frontdoor_custom_domain.tls_default.validation_token
  }
}

# No Azure DNS zone: fails.
resource "azurerm_cdn_frontdoor_custom_domain" "no_zone" {
  name                     = "no-zone"
  cdn_frontdoor_profile_id = local.profile_id
  host_name                = "no-zone.tayzu.example.org"

  tls {
    certificate_type = "ManagedCertificate"
    minimum_version  = "TLS12"
  }
}

resource "azurerm_dns_txt_record" "no_zone_validation" {
  name                = "_dnsauth.no-zone"
  zone_name           = azurerm_dns_zone.public.name
  resource_group_name = "rg"
  ttl                 = 3600

  record {
    value = azurerm_cdn_frontdoor_custom_domain.no_zone.validation_token
  }
}

# A literal zone id, a zone the IaC does not declare: fails.
resource "azurerm_cdn_frontdoor_custom_domain" "literal_zone" {
  name                     = "literal-zone"
  cdn_frontdoor_profile_id = local.profile_id
  dns_zone_id              = "/subscriptions/0/resourceGroups/rg/providers/Microsoft.Network/dnsZones/other.example.org"
  host_name                = "literal-zone.other.example.org"

  tls {
    certificate_type = "ManagedCertificate"
    minimum_version  = "TLS12"
  }
}

resource "azurerm_dns_txt_record" "literal_zone_validation" {
  name                = "_dnsauth.literal-zone"
  zone_name           = azurerm_dns_zone.public.name
  resource_group_name = "rg"
  ttl                 = 3600

  record {
    value = azurerm_cdn_frontdoor_custom_domain.literal_zone.validation_token
  }
}

# No validation record in the zone: fails.
resource "azurerm_cdn_frontdoor_custom_domain" "no_validation_record" {
  name                     = "no-validation-record"
  cdn_frontdoor_profile_id = local.profile_id
  dns_zone_id              = azurerm_dns_zone.public.id
  host_name                = "no-validation.tayzu.example.org"

  tls {
    certificate_type = "ManagedCertificate"
    minimum_version  = "TLS12"
  }
}

# An endpoint a CNAME record routes to: passes.
resource "azurerm_cdn_frontdoor_endpoint" "cname" {
  name                     = "afd-cname"
  cdn_frontdoor_profile_id = local.profile_id
}

resource "azurerm_dns_cname_record" "app" {
  name                = "app"
  zone_name           = azurerm_dns_zone.public.name
  resource_group_name = "rg"
  ttl                 = 3600
  record              = azurerm_cdn_frontdoor_endpoint.cname.host_name
}

# An endpoint an alias A record at the zone apex routes to: passes.
resource "azurerm_cdn_frontdoor_endpoint" "apex" {
  name                     = "afd-apex"
  cdn_frontdoor_profile_id = local.profile_id
}

resource "azurerm_dns_a_record" "apex" {
  name                = "@"
  zone_name           = azurerm_dns_zone.public.name
  resource_group_name = "rg"
  ttl                 = 3600
  target_resource_id  = azurerm_cdn_frontdoor_endpoint.apex.id
}

# An endpoint no record routes to: fails.
resource "azurerm_cdn_frontdoor_endpoint" "unrouted" {
  name                     = "afd-unrouted"
  cdn_frontdoor_profile_id = local.profile_id
}

# Other records of the zone (an SPF record and a DKIM record of an email
# domain): neither passed nor failed.
resource "azurerm_dns_txt_record" "spf" {
  name                = "@"
  zone_name           = azurerm_dns_zone.public.name
  resource_group_name = "rg"
  ttl                 = 3600

  record {
    value = "v=spf1 -all"
  }
}

resource "azurerm_dns_cname_record" "dkim" {
  name                = "selector1-azurecomm-prod-net._domainkey"
  zone_name           = azurerm_dns_zone.public.name
  resource_group_name = "rg"
  ttl                 = 3600
  record              = "selector1-azurecomm-prod-net._domainkey.azurecomm.net"
}
