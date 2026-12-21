# The self-test root of policy TAYZU_ACS_002 (046 task 7.3, design D5; Q3,
# Q41; N25): Europe as the data location, a dedicated customer-managed domain,
# engagement and click tracking off, a single sender username; the location
# the top-level argument, never in the body (Q89). Read by
# apps/api/src/infra-email.test.ts only. Never applied, never part of infra/.

variable "environment" {
  type = string
}

# The secrets gate of the root (design D5, N10): the domain is linked only once it is on
# (Resolved decision Q90). The policy does not read linkedDomains; the conditional proves the
# ACS resource is still graded with it.
variable "workload_secrets_ready" {
  type    = bool
  default = false
}

locals {
  resource_group_id = "/subscriptions/sub/resourceGroups/rg"
}

# ---------------------------------------------------------------------------
# Pass.
# ---------------------------------------------------------------------------

# The ACS resource, location "global" as the top-level argument, the domain linked behind
# the secrets gate (Q90).
resource "azapi_resource" "acs" {
  type      = "Microsoft.Communication/communicationServices@2026-03-18"
  name      = "tayzu-${var.environment}-acs"
  parent_id = local.resource_group_id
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
  name      = "tayzu-${var.environment}-email"
  parent_id = local.resource_group_id
  location  = "global"

  body = {
    properties = {
      dataLocation = "Europe"
    }
  }
}

resource "azapi_resource" "domain" {
  type      = "Microsoft.Communication/emailServices/domains@2023-04-01"
  name      = "mail.example.test"
  parent_id = azapi_resource.email_service.id
  location  = "global"

  body = {
    properties = {
      domainManagement       = "CustomerManaged"
      userEngagementTracking = "Disabled"
    }
  }
}

resource "azapi_resource" "sender" {
  type      = "Microsoft.Communication/emailServices/domains/senderUsernames@2023-04-01"
  name      = "no-reply"
  parent_id = azapi_resource.domain.id

  body = {
    properties = {
      username    = "no-reply"
      displayName = "Tayzu"
    }
  }
}

# Another provider: outside the policy.
resource "azapi_resource" "relay" {
  type      = "Microsoft.Relay/namespaces@2024-01-01"
  name      = "tayzu-fixture-relay"
  parent_id = local.resource_group_id
  location  = "northeurope"

  body = {
    sku = {
      name = "Standard"
    }
  }
}

# ---------------------------------------------------------------------------
# Fail.
# ---------------------------------------------------------------------------

# Resolved decision Q89: the location is the top-level argument, never in the
# body. The ACS resource with location "global" in the body only.
resource "azapi_resource" "acs_body_location" {
  type      = "Microsoft.Communication/communicationServices@2026-03-18"
  name      = "tayzu-${var.environment}-acs-2"
  parent_id = local.resource_group_id

  body = {
    location = "global"
    properties = {
      dataLocation     = "Europe"
      disableLocalAuth = true
    }
  }
}

# The ACS resource with location "global" both top-level and in the body.
resource "azapi_resource" "acs_both_locations" {
  type      = "Microsoft.Communication/communicationServices@2026-03-18"
  name      = "tayzu-${var.environment}-acs-3"
  parent_id = local.resource_group_id
  location  = "global"

  body = {
    location = "global"
    properties = {
      dataLocation     = "Europe"
      disableLocalAuth = true
    }
  }
}

# The ACS resource with no location at all.
resource "azapi_resource" "acs_no_location" {
  type      = "Microsoft.Communication/communicationServices@2026-03-18"
  name      = "tayzu-${var.environment}-acs-4"
  parent_id = local.resource_group_id

  body = {
    properties = {
      dataLocation     = "Europe"
      disableLocalAuth = true
    }
  }
}

# The email service with location "global" in the body only.
resource "azapi_resource" "email_service_body_location" {
  type      = "Microsoft.Communication/emailServices@2023-04-01"
  name      = "tayzu-${var.environment}-email-2"
  parent_id = local.resource_group_id

  body = {
    location = "global"
    properties = {
      dataLocation = "Europe"
    }
  }
}

# The domain with location "global" in the body.
resource "azapi_resource" "domain_body_location" {
  type      = "Microsoft.Communication/emailServices/domains@2023-04-01"
  name      = "mail-2.example.test"
  parent_id = azapi_resource.email_service.id

  body = {
    location = "global"
    properties = {
      domainManagement       = "CustomerManaged"
      userEngagementTracking = "Disabled"
    }
  }
}

# The domain in a region.
resource "azapi_resource" "domain_regional" {
  type      = "Microsoft.Communication/emailServices/domains@2023-04-01"
  name      = "mail-3.example.test"
  parent_id = azapi_resource.email_service.id
  location  = "northeurope"

  body = {
    properties = {
      domainManagement       = "CustomerManaged"
      userEngagementTracking = "Disabled"
    }
  }
}

# The sender with a location in the body.
resource "azapi_resource" "sender_body_location" {
  type      = "Microsoft.Communication/emailServices/domains/senderUsernames@2023-04-01"
  name      = "alerts"
  parent_id = azapi_resource.domain.id

  body = {
    location = "global"
    properties = {
      username = "alerts"
    }
  }
}

# A regional location instead of "global".
resource "azapi_resource" "acs_regional" {
  type      = "Microsoft.Communication/communicationServices@2026-03-18"
  name      = "acs-regional"
  parent_id = local.resource_group_id
  location  = "northeurope"

  body = {
    properties = {
      dataLocation     = "Europe"
      disableLocalAuth = true
    }
  }
}

# Data outside Europe.
resource "azapi_resource" "acs_united_states" {
  type      = "Microsoft.Communication/communicationServices@2026-03-18"
  name      = "acs-united-states"
  parent_id = local.resource_group_id
  location  = "global"

  body = {
    properties = {
      dataLocation     = "United States"
      disableLocalAuth = true
    }
  }
}

# Access keys still authenticate.
resource "azapi_resource" "acs_local_auth" {
  type      = "Microsoft.Communication/communicationServices@2026-03-18"
  name      = "acs-local-auth"
  parent_id = local.resource_group_id
  location  = "global"

  body = {
    properties = {
      dataLocation     = "Europe"
      disableLocalAuth = false
    }
  }
}

# Local authentication left to the default.
resource "azapi_resource" "acs_local_auth_default" {
  type      = "Microsoft.Communication/communicationServices@2026-03-18"
  name      = "acs-local-auth-default"
  parent_id = local.resource_group_id
  location  = "global"

  body = {
    properties = {
      dataLocation = "Europe"
    }
  }
}

# The email service's data outside Europe.
resource "azapi_resource" "email_service_united_states" {
  type      = "Microsoft.Communication/emailServices@2023-04-01"
  name      = "email-united-states"
  parent_id = local.resource_group_id
  location  = "global"

  body = {
    properties = {
      dataLocation = "United States"
    }
  }
}

# The email service in a region instead of "global".
resource "azapi_resource" "email_service_regional" {
  type      = "Microsoft.Communication/emailServices@2023-04-01"
  name      = "email-regional"
  parent_id = local.resource_group_id
  location  = "northeurope"

  body = {
    properties = {
      dataLocation = "Europe"
    }
  }
}

# The shared Azure-managed domain, not a dedicated one.
resource "azapi_resource" "domain_azure_managed" {
  type      = "Microsoft.Communication/emailServices/domains@2023-04-01"
  name      = "AzureManagedDomain"
  parent_id = azapi_resource.email_service.id
  location  = "global"

  body = {
    properties = {
      domainManagement       = "AzureManaged"
      userEngagementTracking = "Disabled"
    }
  }
}

# Engagement and click tracking on.
resource "azapi_resource" "domain_tracking" {
  type      = "Microsoft.Communication/emailServices/domains@2023-04-01"
  name      = "tracked.example.test"
  parent_id = azapi_resource.email_service.id
  location  = "global"

  body = {
    properties = {
      domainManagement       = "CustomerManaged"
      userEngagementTracking = "Enabled"
    }
  }
}

# Engagement tracking left to the default.
resource "azapi_resource" "domain_tracking_default" {
  type      = "Microsoft.Communication/emailServices/domains@2023-04-01"
  name      = "default.example.test"
  parent_id = azapi_resource.email_service.id
  location  = "global"

  body = {
    properties = {
      domainManagement = "CustomerManaged"
    }
  }
}

# A sender named with a whole address, not one local part.
resource "azapi_resource" "sender_address" {
  type      = "Microsoft.Communication/emailServices/domains/senderUsernames@2023-04-01"
  name      = "no-reply@mail.example.test"
  parent_id = azapi_resource.domain.id

  body = {
    properties = {
      username = "no-reply@mail.example.test"
    }
  }
}

# Another Microsoft.Communication type, which D5 does not declare.
resource "azapi_resource" "suppression_list" {
  type      = "Microsoft.Communication/emailServices/domains/suppressionLists@2024-09-01-preview"
  name      = "suppressions"
  parent_id = azapi_resource.domain.id

  body = {
    properties = {
      listName = "suppressions"
    }
  }
}
