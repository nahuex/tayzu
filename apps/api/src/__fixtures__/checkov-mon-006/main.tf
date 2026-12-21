# The self-test root of policy TAYZU_MON_006 (046 task 8.8, design D11, D16;
# Q11; N5): the monthly budget notifies an action group at 50, 80 and 100 %
# actual and 100 % forecast. Read by apps/api/src/infra-monitoring.test.ts
# only; never applied, never part of infra/.
#
# The module "budget" holds the shape the real tree takes: every notification
# to the action group id the root builds from the resource group's id and the
# group's name (the root-built-id precedent). The budgets below grade one
# property each; their action group id is a literal, which the policy reads
# the same way.

variable "region" {
  type = string
}

variable "amount" {
  type      = number
  sensitive = true
}

data "azurerm_resource_group" "environment" {
  name = "tayzu-fixture"
}

data "azurerm_subscription" "current" {}

module "budget" {
  source          = "./modules/budget"
  amount          = var.amount
  action_group_id = "${data.azurerm_resource_group.environment.id}/providers/Microsoft.Insights/actionGroups/tayzu-fixture-alerts"
}

# The four notifications to the action group: passes.
resource "azurerm_consumption_budget_subscription" "compliant" {
  name            = "compliant"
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
    contact_groups = ["/subscriptions/s/resourceGroups/rg/providers/Microsoft.Insights/actionGroups/tayzu-fixture-alerts"]
  }
  notification {
    threshold      = 80
    threshold_type = "Actual"
    operator       = "GreaterThanOrEqualTo"
    contact_groups = ["/subscriptions/s/resourceGroups/rg/providers/Microsoft.Insights/actionGroups/tayzu-fixture-alerts"]
  }
  notification {
    threshold      = 100
    threshold_type = "Actual"
    operator       = "GreaterThanOrEqualTo"
    contact_groups = ["/subscriptions/s/resourceGroups/rg/providers/Microsoft.Insights/actionGroups/tayzu-fixture-alerts"]
  }
  notification {
    threshold      = 100
    threshold_type = "Forecasted"
    operator       = "GreaterThanOrEqualTo"
    contact_groups = ["/subscriptions/s/resourceGroups/rg/providers/Microsoft.Insights/actionGroups/tayzu-fixture-alerts"]
  }
}

# time_grain and the actual threshold types left to the provider's defaults (Monthly, Actual), operators GreaterThan: passes.
resource "azurerm_consumption_budget_subscription" "defaults" {
  name            = "defaults"
  subscription_id = data.azurerm_subscription.current.id
  amount          = var.amount

  time_period {
    start_date = "2027-01-01T00:00:00Z"
  }

  notification {
    threshold      = 50
    operator       = "GreaterThan"
    contact_groups = ["/subscriptions/s/resourceGroups/rg/providers/Microsoft.Insights/actionGroups/tayzu-fixture-alerts"]
  }
  notification {
    threshold      = 80
    operator       = "GreaterThan"
    contact_groups = ["/subscriptions/s/resourceGroups/rg/providers/Microsoft.Insights/actionGroups/tayzu-fixture-alerts"]
  }
  notification {
    threshold      = 100
    operator       = "GreaterThan"
    contact_groups = ["/subscriptions/s/resourceGroups/rg/providers/Microsoft.Insights/actionGroups/tayzu-fixture-alerts"]
  }
  notification {
    threshold      = 100
    threshold_type = "Forecasted"
    operator       = "GreaterThan"
    contact_groups = ["/subscriptions/s/resourceGroups/rg/providers/Microsoft.Insights/actionGroups/tayzu-fixture-alerts"]
  }
}

# A fifth notification to the action group, beside the four (left open): passes.
resource "azurerm_consumption_budget_subscription" "extra_notification" {
  name            = "extra-notification"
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
    contact_groups = ["/subscriptions/s/resourceGroups/rg/providers/Microsoft.Insights/actionGroups/tayzu-fixture-alerts"]
  }
  notification {
    threshold      = 80
    threshold_type = "Actual"
    operator       = "GreaterThanOrEqualTo"
    contact_groups = ["/subscriptions/s/resourceGroups/rg/providers/Microsoft.Insights/actionGroups/tayzu-fixture-alerts"]
  }
  notification {
    threshold      = 100
    threshold_type = "Actual"
    operator       = "GreaterThanOrEqualTo"
    contact_groups = ["/subscriptions/s/resourceGroups/rg/providers/Microsoft.Insights/actionGroups/tayzu-fixture-alerts"]
  }
  notification {
    threshold      = 100
    threshold_type = "Forecasted"
    operator       = "GreaterThanOrEqualTo"
    contact_groups = ["/subscriptions/s/resourceGroups/rg/providers/Microsoft.Insights/actionGroups/tayzu-fixture-alerts"]
  }
  notification {
    threshold      = 90
    threshold_type = "Forecasted"
    operator       = "GreaterThanOrEqualTo"
    contact_groups = ["/subscriptions/s/resourceGroups/rg/providers/Microsoft.Insights/actionGroups/tayzu-fixture-alerts"]
  }
}

# No 50 % actual notification: fails.
resource "azurerm_consumption_budget_subscription" "no_50" {
  name            = "no-50"
  subscription_id = data.azurerm_subscription.current.id
  amount          = var.amount
  time_grain      = "Monthly"

  time_period {
    start_date = "2027-01-01T00:00:00Z"
  }

  notification {
    threshold      = 80
    threshold_type = "Actual"
    operator       = "GreaterThanOrEqualTo"
    contact_groups = ["/subscriptions/s/resourceGroups/rg/providers/Microsoft.Insights/actionGroups/tayzu-fixture-alerts"]
  }
  notification {
    threshold      = 100
    threshold_type = "Actual"
    operator       = "GreaterThanOrEqualTo"
    contact_groups = ["/subscriptions/s/resourceGroups/rg/providers/Microsoft.Insights/actionGroups/tayzu-fixture-alerts"]
  }
  notification {
    threshold      = 100
    threshold_type = "Forecasted"
    operator       = "GreaterThanOrEqualTo"
    contact_groups = ["/subscriptions/s/resourceGroups/rg/providers/Microsoft.Insights/actionGroups/tayzu-fixture-alerts"]
  }
}

# No 80 % actual notification: fails.
resource "azurerm_consumption_budget_subscription" "no_80" {
  name            = "no-80"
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
    contact_groups = ["/subscriptions/s/resourceGroups/rg/providers/Microsoft.Insights/actionGroups/tayzu-fixture-alerts"]
  }
  notification {
    threshold      = 100
    threshold_type = "Actual"
    operator       = "GreaterThanOrEqualTo"
    contact_groups = ["/subscriptions/s/resourceGroups/rg/providers/Microsoft.Insights/actionGroups/tayzu-fixture-alerts"]
  }
  notification {
    threshold      = 100
    threshold_type = "Forecasted"
    operator       = "GreaterThanOrEqualTo"
    contact_groups = ["/subscriptions/s/resourceGroups/rg/providers/Microsoft.Insights/actionGroups/tayzu-fixture-alerts"]
  }
}

# No 100 % actual notification: fails.
resource "azurerm_consumption_budget_subscription" "no_100_actual" {
  name            = "no-100-actual"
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
    contact_groups = ["/subscriptions/s/resourceGroups/rg/providers/Microsoft.Insights/actionGroups/tayzu-fixture-alerts"]
  }
  notification {
    threshold      = 80
    threshold_type = "Actual"
    operator       = "GreaterThanOrEqualTo"
    contact_groups = ["/subscriptions/s/resourceGroups/rg/providers/Microsoft.Insights/actionGroups/tayzu-fixture-alerts"]
  }
  notification {
    threshold      = 100
    threshold_type = "Forecasted"
    operator       = "GreaterThanOrEqualTo"
    contact_groups = ["/subscriptions/s/resourceGroups/rg/providers/Microsoft.Insights/actionGroups/tayzu-fixture-alerts"]
  }
}

# No 100 % forecast notification: fails.
resource "azurerm_consumption_budget_subscription" "no_forecast" {
  name            = "no-forecast"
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
    contact_groups = ["/subscriptions/s/resourceGroups/rg/providers/Microsoft.Insights/actionGroups/tayzu-fixture-alerts"]
  }
  notification {
    threshold      = 80
    threshold_type = "Actual"
    operator       = "GreaterThanOrEqualTo"
    contact_groups = ["/subscriptions/s/resourceGroups/rg/providers/Microsoft.Insights/actionGroups/tayzu-fixture-alerts"]
  }
  notification {
    threshold      = 100
    threshold_type = "Actual"
    operator       = "GreaterThanOrEqualTo"
    contact_groups = ["/subscriptions/s/resourceGroups/rg/providers/Microsoft.Insights/actionGroups/tayzu-fixture-alerts"]
  }
}

# The forecast notification at 90 %, not 100 %: fails.
resource "azurerm_consumption_budget_subscription" "forecast_at_90" {
  name            = "forecast-at-90"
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
    contact_groups = ["/subscriptions/s/resourceGroups/rg/providers/Microsoft.Insights/actionGroups/tayzu-fixture-alerts"]
  }
  notification {
    threshold      = 80
    threshold_type = "Actual"
    operator       = "GreaterThanOrEqualTo"
    contact_groups = ["/subscriptions/s/resourceGroups/rg/providers/Microsoft.Insights/actionGroups/tayzu-fixture-alerts"]
  }
  notification {
    threshold      = 100
    threshold_type = "Actual"
    operator       = "GreaterThanOrEqualTo"
    contact_groups = ["/subscriptions/s/resourceGroups/rg/providers/Microsoft.Insights/actionGroups/tayzu-fixture-alerts"]
  }
  notification {
    threshold      = 90
    threshold_type = "Forecasted"
    operator       = "GreaterThanOrEqualTo"
    contact_groups = ["/subscriptions/s/resourceGroups/rg/providers/Microsoft.Insights/actionGroups/tayzu-fixture-alerts"]
  }
}

# 100 % forecast but no 100 % actual (the forecast cannot stand for it): fails.
resource "azurerm_consumption_budget_subscription" "forecast_only_at_100" {
  name            = "forecast-only-at-100"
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
    contact_groups = ["/subscriptions/s/resourceGroups/rg/providers/Microsoft.Insights/actionGroups/tayzu-fixture-alerts"]
  }
  notification {
    threshold      = 80
    threshold_type = "Actual"
    operator       = "GreaterThanOrEqualTo"
    contact_groups = ["/subscriptions/s/resourceGroups/rg/providers/Microsoft.Insights/actionGroups/tayzu-fixture-alerts"]
  }
  notification {
    threshold      = 100
    threshold_type = "Forecasted"
    operator       = "GreaterThanOrEqualTo"
    contact_groups = ["/subscriptions/s/resourceGroups/rg/providers/Microsoft.Insights/actionGroups/tayzu-fixture-alerts"]
  }
}

# The 50 % notification with operator EqualTo: fails.
resource "azurerm_consumption_budget_subscription" "equal_operator" {
  name            = "equal-operator"
  subscription_id = data.azurerm_subscription.current.id
  amount          = var.amount
  time_grain      = "Monthly"

  time_period {
    start_date = "2027-01-01T00:00:00Z"
  }

  notification {
    threshold      = 50
    threshold_type = "Actual"
    operator       = "EqualTo"
    contact_groups = ["/subscriptions/s/resourceGroups/rg/providers/Microsoft.Insights/actionGroups/tayzu-fixture-alerts"]
  }
  notification {
    threshold      = 80
    threshold_type = "Actual"
    operator       = "GreaterThanOrEqualTo"
    contact_groups = ["/subscriptions/s/resourceGroups/rg/providers/Microsoft.Insights/actionGroups/tayzu-fixture-alerts"]
  }
  notification {
    threshold      = 100
    threshold_type = "Actual"
    operator       = "GreaterThanOrEqualTo"
    contact_groups = ["/subscriptions/s/resourceGroups/rg/providers/Microsoft.Insights/actionGroups/tayzu-fixture-alerts"]
  }
  notification {
    threshold      = 100
    threshold_type = "Forecasted"
    operator       = "GreaterThanOrEqualTo"
    contact_groups = ["/subscriptions/s/resourceGroups/rg/providers/Microsoft.Insights/actionGroups/tayzu-fixture-alerts"]
  }
}

# The 80 % notification to an address list, not the action group: fails.
resource "azurerm_consumption_budget_subscription" "emails_only" {
  name            = "emails-only"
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
    contact_groups = ["/subscriptions/s/resourceGroups/rg/providers/Microsoft.Insights/actionGroups/tayzu-fixture-alerts"]
  }
  notification {
    threshold      = 80
    threshold_type = "Actual"
    operator       = "GreaterThanOrEqualTo"
    contact_roles  = ["Owner"]
  }
  notification {
    threshold      = 100
    threshold_type = "Actual"
    operator       = "GreaterThanOrEqualTo"
    contact_groups = ["/subscriptions/s/resourceGroups/rg/providers/Microsoft.Insights/actionGroups/tayzu-fixture-alerts"]
  }
  notification {
    threshold      = 100
    threshold_type = "Forecasted"
    operator       = "GreaterThanOrEqualTo"
    contact_groups = ["/subscriptions/s/resourceGroups/rg/providers/Microsoft.Insights/actionGroups/tayzu-fixture-alerts"]
  }
}

# The 100 % notification to the resource group id, not an action group: fails.
resource "azurerm_consumption_budget_subscription" "not_an_action_group" {
  name            = "not-an-action-group"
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
    contact_groups = ["/subscriptions/s/resourceGroups/rg/providers/Microsoft.Insights/actionGroups/tayzu-fixture-alerts"]
  }
  notification {
    threshold      = 80
    threshold_type = "Actual"
    operator       = "GreaterThanOrEqualTo"
    contact_groups = ["/subscriptions/s/resourceGroups/rg/providers/Microsoft.Insights/actionGroups/tayzu-fixture-alerts"]
  }
  notification {
    threshold      = 100
    threshold_type = "Actual"
    operator       = "GreaterThanOrEqualTo"
    contact_groups = ["/subscriptions/s/resourceGroups/rg"]
  }
  notification {
    threshold      = 100
    threshold_type = "Forecasted"
    operator       = "GreaterThanOrEqualTo"
    contact_groups = ["/subscriptions/s/resourceGroups/rg/providers/Microsoft.Insights/actionGroups/tayzu-fixture-alerts"]
  }
}

# The 100 % forecast notification to two groups: fails.
resource "azurerm_consumption_budget_subscription" "two_groups" {
  name            = "two-groups"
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
    contact_groups = ["/subscriptions/s/resourceGroups/rg/providers/Microsoft.Insights/actionGroups/tayzu-fixture-alerts"]
  }
  notification {
    threshold      = 80
    threshold_type = "Actual"
    operator       = "GreaterThanOrEqualTo"
    contact_groups = ["/subscriptions/s/resourceGroups/rg/providers/Microsoft.Insights/actionGroups/tayzu-fixture-alerts"]
  }
  notification {
    threshold      = 100
    threshold_type = "Actual"
    operator       = "GreaterThanOrEqualTo"
    contact_groups = ["/subscriptions/s/resourceGroups/rg/providers/Microsoft.Insights/actionGroups/tayzu-fixture-alerts"]
  }
  notification {
    threshold      = 100
    threshold_type = "Forecasted"
    operator       = "GreaterThanOrEqualTo"
    contact_groups = ["/subscriptions/s/resourceGroups/rg/providers/Microsoft.Insights/actionGroups/tayzu-fixture-alerts", "/subscriptions/s/resourceGroups/rg/providers/Microsoft.Insights/actionGroups/other"]
  }
}

# A disabled notification beside the four: fails.
resource "azurerm_consumption_budget_subscription" "disabled_notification" {
  name            = "disabled-notification"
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
    contact_groups = ["/subscriptions/s/resourceGroups/rg/providers/Microsoft.Insights/actionGroups/tayzu-fixture-alerts"]
  }
  notification {
    threshold      = 80
    threshold_type = "Actual"
    operator       = "GreaterThanOrEqualTo"
    contact_groups = ["/subscriptions/s/resourceGroups/rg/providers/Microsoft.Insights/actionGroups/tayzu-fixture-alerts"]
  }
  notification {
    threshold      = 100
    threshold_type = "Actual"
    operator       = "GreaterThanOrEqualTo"
    contact_groups = ["/subscriptions/s/resourceGroups/rg/providers/Microsoft.Insights/actionGroups/tayzu-fixture-alerts"]
  }
  notification {
    threshold      = 100
    threshold_type = "Forecasted"
    operator       = "GreaterThanOrEqualTo"
    contact_groups = ["/subscriptions/s/resourceGroups/rg/providers/Microsoft.Insights/actionGroups/tayzu-fixture-alerts"]
  }
  notification {
    threshold      = 90
    threshold_type = "Actual"
    operator       = "GreaterThanOrEqualTo"
    contact_groups = ["/subscriptions/s/resourceGroups/rg/providers/Microsoft.Insights/actionGroups/tayzu-fixture-alerts"]
    enabled        = false
  }
}

# A quarterly budget: fails.
resource "azurerm_consumption_budget_subscription" "quarterly" {
  name            = "quarterly"
  subscription_id = data.azurerm_subscription.current.id
  amount          = var.amount
  time_grain      = "Quarterly"

  time_period {
    start_date = "2027-01-01T00:00:00Z"
  }

  notification {
    threshold      = 50
    threshold_type = "Actual"
    operator       = "GreaterThanOrEqualTo"
    contact_groups = ["/subscriptions/s/resourceGroups/rg/providers/Microsoft.Insights/actionGroups/tayzu-fixture-alerts"]
  }
  notification {
    threshold      = 80
    threshold_type = "Actual"
    operator       = "GreaterThanOrEqualTo"
    contact_groups = ["/subscriptions/s/resourceGroups/rg/providers/Microsoft.Insights/actionGroups/tayzu-fixture-alerts"]
  }
  notification {
    threshold      = 100
    threshold_type = "Actual"
    operator       = "GreaterThanOrEqualTo"
    contact_groups = ["/subscriptions/s/resourceGroups/rg/providers/Microsoft.Insights/actionGroups/tayzu-fixture-alerts"]
  }
  notification {
    threshold      = 100
    threshold_type = "Forecasted"
    operator       = "GreaterThanOrEqualTo"
    contact_groups = ["/subscriptions/s/resourceGroups/rg/providers/Microsoft.Insights/actionGroups/tayzu-fixture-alerts"]
  }
}
