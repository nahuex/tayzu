# The shape of infra/modules/alerts for the TAYZU_MON_004 self-test (046 task
# 8.8): the action group beside the rules, the rules declared with a for_each
# over a manifest read with jsondecode(file(...)), which Checkov grades once,
# unexpanded, as it does the real manifest.

variable "location" {
  type = string
}

variable "workspace_id" {
  type = string
}

variable "target_id" {
  type = string
}

locals {
  manifest  = jsondecode(file("${path.module}/alerts.json"))
  scheduled = { for alert in local.manifest.alerts : alert.name => alert if alert.kind == "scheduled_query" }
  metric    = { for alert in local.manifest.alerts : alert.name => alert if alert.kind == "metric" }
}

resource "azurerm_monitor_action_group" "environment" {
  name                = "tayzu-fixture-alerts"
  resource_group_name = "rg"
  short_name          = "tayzu-fix"
}

resource "azurerm_monitor_scheduled_query_rules_alert_v2" "rule" {
  for_each = local.scheduled

  name                 = each.key
  resource_group_name  = "rg"
  location             = var.location
  scopes               = [var.workspace_id]
  severity             = each.value.severity
  evaluation_frequency = each.value.frequency
  window_duration      = each.value.window

  criteria {
    query                   = each.value.query
    time_aggregation_method = "Total"
    metric_measure_column   = each.value.measure_column
    operator                = each.value.operator
    threshold               = each.value.threshold
  }

  action {
    action_groups = [azurerm_monitor_action_group.environment.id]
  }
}

resource "azurerm_monitor_metric_alert" "rule" {
  for_each = local.metric

  name                = each.key
  resource_group_name = "rg"
  scopes              = [var.target_id]
  severity            = each.value.severity
  frequency           = each.value.frequency
  window_size         = each.value.window

  criteria {
    metric_namespace = each.value.metric_namespace
    metric_name      = each.value.metric_name
    aggregation      = each.value.aggregation
    operator         = each.value.operator
    threshold        = each.value.threshold
  }

  action {
    action_group_id = azurerm_monitor_action_group.environment.id
  }
}
