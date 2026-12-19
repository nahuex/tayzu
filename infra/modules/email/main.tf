# The `email` module of design D1 (046): Azure Communication Services and its
# email resources, the narrow `Tayzu ACS Email Sender` role with its
# assignments, and the sending domain's SPF, DKIM and DMARC records (design
# D3, D5; Q3, Q41, Q55, Q80, Q89, Q90; N25). They are in one module because
# Checkov makes no connection across modules (policies TAYZU_ACS_001 to
# TAYZU_ACS_003). The names come from root locals, which also build the
# workloads' ACS_ENDPOINT and EMAIL_SENDER_ADDRESS, so no output of this
# module is read elsewhere. Every invariant-bearing argument is a literal or
# a plain variable, so that the static checks see it (design D2).

# ---- The ACS resource, the email service, the domain and the sender ----

# Declared through azapi with no response_export_values, so the access keys
# and connection strings never reach the state (Q41); the secrets check
# refuses azurerm_communication_service. Local authentication is off, so only
# Entra tokens authenticate (`048` D13). ACS is global and keeps its data in
# Europe (Q3); the location is the top-level argument, never in the body
# (Q89; policies TAYZU_ACS_002 and TAYZU_NET_006). Azure links only a
# verified domain, so the domain is linked only once `049` has verified it
# (Domain, SPF, DKIM, DKIM2), behind the same workload_secrets_ready gate as
# the apps, the jobs and the role assignments; the first apply leaves it
# unlinked (Q90).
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

# The Email Communication Service, global, its data in Europe (Q3, Q89).
resource "azapi_resource" "email_service" {
  type      = "Microsoft.Communication/emailServices@2026-03-18"
  name      = var.email_service_name
  parent_id = var.resource_group_id
  location  = "global"

  body = {
    properties = {
      dataLocation = "Europe"
    }
  }
}

# The dedicated, customer-managed sending domain, one label under the public
# host name, with engagement (open and click) tracking off (N25). Its
# verification records are exported, never a key, so the domain's ownership
# TXT value joins the SPF record set below.
resource "azapi_resource" "domain" {
  type      = "Microsoft.Communication/emailServices/domains@2026-03-18"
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

# The single sender: its name is its username, one local part (N25).
resource "azapi_resource" "sender" {
  type      = "Microsoft.Communication/emailServices/domains/senderUsernames@2026-03-18"
  name      = var.sender_username
  parent_id = azapi_resource.domain.id

  body = {
    properties = {
      username = var.sender_username
    }
  }
}

# ---- The Tayzu ACS Email Sender role and its assignments (D5; Q55, Q80;
# policy TAYZU_ACS_001) ----

# The only actions Microsoft documents for sending with an Entra identity; no
# built-in role is that narrow. Defined and assignable at the one sending ACS
# resource only. The residual, that CommunicationServices/Write can change
# the ACS resource itself, is in the design's Risks and secrets.md.
resource "azurerm_role_definition" "acs_email_sender" {
  # Deterministic (046 Q93): the bootstrap's role-assignment condition names
  # this id before the first apply, and a recreation keeps it. Unique per
  # environment and role.
  role_definition_id = uuidv5("url", "https://tayzu.dev/${var.environment}/role/acs-email-sender")

  name              = "Tayzu ACS Email Sender"
  description       = "Sends email through the one Tayzu ACS resource with an Entra token (046 design D5, Q55)."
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

# The assignments are created once workload_secrets_ready is on, with the
# apps and jobs that send email (design D5, N10), in the one gate form
# Checkov renders (policy TAYZU_APP_006).

# The identities of the API and the warning job, the only workloads that
# declare ACS_ENDPOINT (design D5).
resource "azurerm_role_assignment" "acs_email_sender" {
  for_each = var.workload_secrets_ready ? var.sender_principal_ids : {}

  scope              = azapi_resource.communication.id
  role_definition_id = azurerm_role_definition.acs_email_sender.role_definition_resource_id
  principal_id       = each.value
  principal_type     = "ServicePrincipal"
}

# The operator PIM group, for the recover:admin-mfa CLI (design D5, Q80).
resource "azurerm_role_assignment" "operator_acs_email_sender" {
  count = var.workload_secrets_ready ? 1 : 0

  scope              = azapi_resource.communication.id
  role_definition_id = azurerm_role_definition.acs_email_sender.role_definition_resource_id
  principal_id       = var.operator_group_object_id
  principal_type     = "Group"
}

# ---- The sending domain's records in the public host name's zone (design
# D3; N25; policy TAYZU_ACS_003) ----

# Record names are relative to the zone. The zone is the edge module's; the
# root makes this module wait for it.

# One TXT record set at the domain: Azure's ownership value and the SPF
# record that authorizes only ACS, with a hard fail.
resource "azurerm_dns_txt_record" "spf" {
  name                = var.domain_label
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

# The two DKIM keys ACS signs with, delegated to Azure.
resource "azurerm_dns_cname_record" "dkim1" {
  name                = "selector1-azurecomm-prod-net._domainkey.${var.domain_label}"
  zone_name           = var.dns_zone_name
  resource_group_name = var.resource_group_name
  ttl                 = 3600
  record              = "selector1-azurecomm-prod-net._domainkey.azurecomm.net"
}

resource "azurerm_dns_cname_record" "dkim2" {
  name                = "selector2-azurecomm-prod-net._domainkey.${var.domain_label}"
  zone_name           = var.dns_zone_name
  resource_group_name = var.resource_group_name
  ttl                 = 3600
  record              = "selector2-azurecomm-prod-net._domainkey.azurecomm.net"
}

# DMARC: receivers reject what fails SPF and DKIM alignment (N25).
resource "azurerm_dns_txt_record" "dmarc" {
  name                = "_dmarc.${var.domain_label}"
  zone_name           = var.dns_zone_name
  resource_group_name = var.resource_group_name
  ttl                 = 3600

  record {
    value = "v=DMARC1; p=reject"
  }
}
