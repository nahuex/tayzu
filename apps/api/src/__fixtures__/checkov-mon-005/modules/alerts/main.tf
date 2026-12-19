# The shape of infra/modules/alerts for the TAYZU_MON_005 self-test (046 task
# 8.8): the action group's two receivers read module variables that the
# caller feeds from root variables with no value.

variable "owner_email" {
  type      = string
  sensitive = true
}

variable "gsoc_email" {
  type      = string
  sensitive = true
}

resource "azurerm_monitor_action_group" "environment" {
  name                = "tayzu-fixture-alerts"
  resource_group_name = "rg"
  short_name          = "tayzu-fix"

  email_receiver {
    name                    = "owner"
    email_address           = var.owner_email
    use_common_alert_schema = true
  }

  email_receiver {
    name                    = "gsoc"
    email_address           = var.gsoc_email
    use_common_alert_schema = true
  }
}
