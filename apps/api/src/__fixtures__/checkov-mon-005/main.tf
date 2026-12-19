# The self-test root of policy TAYZU_MON_005 (046 task 8.8, design D1, D11;
# Q13; N5): the action group emails exactly two receivers, each address a
# variable, none a literal. Read by apps/api/src/infra-monitoring.test.ts
# only; never applied, never part of infra/. The addresses below are reserved
# example domains (RFC 2606), never real ones.
#
# The module "alerts" holds the shape the real tree takes: the receivers read
# module variables fed by root variables that have no value (none in
# fixture.tfvars.json). The action groups below grade one property each.

variable "region" {
  type = string
}

variable "alert_owner_email" {
  type      = string
  sensitive = true
}

variable "alert_gsoc_email" {
  type      = string
  sensitive = true
}

variable "defaulted_email" {
  type      = string
  sensitive = true
  default   = "owner@example.com"
}

locals {
  team_mailbox = "platform-team"
}

module "alerts" {
  source      = "./modules/alerts"
  owner_email = var.alert_owner_email
  gsoc_email  = var.alert_gsoc_email
}

# Two receivers, each a variable: passes.
resource "azurerm_monitor_action_group" "compliant" {
  name                = "compliant"
  resource_group_name = "rg"
  short_name          = "compliant"

  email_receiver {
    name          = "owner"
    email_address = var.alert_owner_email
  }

  email_receiver {
    name          = "gsoc"
    email_address = var.alert_gsoc_email
  }
}

# Enabled explicitly: passes.
resource "azurerm_monitor_action_group" "enabled_explicitly" {
  name                = "enabled-explicitly"
  resource_group_name = "rg"
  short_name          = "enabled"
  enabled             = true

  email_receiver {
    name          = "owner"
    email_address = var.alert_owner_email
  }

  email_receiver {
    name          = "gsoc"
    email_address = var.alert_gsoc_email
  }
}

# A literal address: fails.
resource "azurerm_monitor_action_group" "literal_address" {
  name                = "literal-address"
  resource_group_name = "rg"
  short_name          = "literal"

  email_receiver {
    name          = "owner"
    email_address = "owner@example.com"
  }

  email_receiver {
    name          = "gsoc"
    email_address = var.alert_gsoc_email
  }
}

# A variable whose committed default is an address: rendered, fails.
resource "azurerm_monitor_action_group" "defaulted_variable" {
  name                = "defaulted-variable"
  resource_group_name = "rg"
  short_name          = "defaulted"

  email_receiver {
    name          = "owner"
    email_address = var.defaulted_email
  }

  email_receiver {
    name          = "gsoc"
    email_address = var.alert_gsoc_email
  }
}

# A local, not a variable: fails.
resource "azurerm_monitor_action_group" "local_address" {
  name                = "local-address"
  resource_group_name = "rg"
  short_name          = "local"

  email_receiver {
    name          = "owner"
    email_address = local.team_mailbox
  }

  email_receiver {
    name          = "gsoc"
    email_address = var.alert_gsoc_email
  }
}

# Only the owner: the GSOC channel is missing, fails.
resource "azurerm_monitor_action_group" "one_receiver" {
  name                = "one-receiver"
  resource_group_name = "rg"
  short_name          = "one"

  email_receiver {
    name          = "owner"
    email_address = var.alert_owner_email
  }
}

# No receiver at all: fails.
resource "azurerm_monitor_action_group" "no_receiver" {
  name                = "no-receiver"
  resource_group_name = "rg"
  short_name          = "none"
}

# A third receiver: fails.
resource "azurerm_monitor_action_group" "three_receivers" {
  name                = "three-receivers"
  resource_group_name = "rg"
  short_name          = "three"

  email_receiver {
    name          = "owner"
    email_address = var.alert_owner_email
  }

  email_receiver {
    name          = "gsoc"
    email_address = var.alert_gsoc_email
  }

  email_receiver {
    name          = "other"
    email_address = var.alert_owner_email
  }
}

# Disabled: fails.
resource "azurerm_monitor_action_group" "disabled" {
  name                = "disabled"
  resource_group_name = "rg"
  short_name          = "disabled"
  enabled             = false

  email_receiver {
    name          = "owner"
    email_address = var.alert_owner_email
  }

  email_receiver {
    name          = "gsoc"
    email_address = var.alert_gsoc_email
  }
}
