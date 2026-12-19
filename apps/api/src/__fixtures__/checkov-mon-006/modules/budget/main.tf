# The shape of infra/modules/budget for the TAYZU_MON_006 self-test (046 task
# 8.8): the budget of the current subscription, its amount from the caller,
# every notification to the action group id the caller builds from the
# resource group's id and the group's name.

variable "amount" {
  type      = number
  sensitive = true
}

variable "action_group_id" {
  type = string
}

data "azurerm_subscription" "current" {}

resource "azurerm_consumption_budget_subscription" "monthly" {
  name            = "tayzu-fixture-monthly"
  subscription_id = data.azurerm_subscription.current.id
  amount          = var.amount
  time_grain      = "Monthly"

  time_period {
    start_date = "2027-01-01T00:00:00Z"
  }

  notification {
    threshold      = 50
    threshold_type = "Actual"
    operator       = "GreaterThanOrEqualTo"
    contact_groups = [var.action_group_id]
  }

  notification {
    threshold      = 80
    threshold_type = "Actual"
    operator       = "GreaterThanOrEqualTo"
    contact_groups = [var.action_group_id]
  }

  notification {
    threshold      = 100
    threshold_type = "Actual"
    operator       = "GreaterThanOrEqualTo"
    contact_groups = [var.action_group_id]
  }

  notification {
    threshold      = 100
    threshold_type = "Forecasted"
    operator       = "GreaterThanOrEqualTo"
    contact_groups = [var.action_group_id]
  }
}
