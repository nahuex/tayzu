# The `budget` module of design D1 (046): the subscription's monthly
# consumption budget, a subscription-level resource outside the environment's
# resource group (design D11, D16; Q11). Its notifications go to the
# environment's action group (policy TAYZU_MON_006).

# The subscription the provider signs in to, never another one (design D16).
data "azurerm_subscription" "current" {}

# 50, 80 and 100 % actual and 100 % forecast, each to the action group
# (design D11). The amount is a sensitive variable supplied in 049, never
# committed (Q11, N5). One subscription may hold both environments, so the
# name carries the environment.
resource "azurerm_consumption_budget_subscription" "monthly" {
  name            = "tayzu-${var.environment}-monthly"
  subscription_id = data.azurerm_subscription.current.id
  amount          = var.amount
  time_grain      = "Monthly"

  # Azure takes a start date on the first of a month and no earlier than the
  # current one, so the first apply sets it to the month of its plan and
  # later plans leave it alone.
  time_period {
    start_date = formatdate("YYYY-MM-01'T'00:00:00Z", plantimestamp())
  }

  lifecycle {
    ignore_changes = [time_period]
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
