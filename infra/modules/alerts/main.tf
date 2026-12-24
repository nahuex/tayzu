# The `alerts` module of design D1 (046): the environment's one action group
# and every alert rule of infra/alerts/alerts.json (design D11; Q13, Q32,
# Q44). Every rule notifies the one action group (Q98; policy TAYZU_MON_004),
# which emails the owner and the Visma GSOC channel (Q13; policy
# TAYZU_MON_005). The manifest holds the data, this module only the resources
# (design D1, Q23).

locals {
  manifest = jsondecode(file("${path.module}/../../alerts/alerts.json"))

  # Q104: with workload_secrets_ready off (the bootstrap window, N10) the apps
  # and jobs do not exist, so a rule that reads one (an app or job metric
  # alert, the API's telemetry absence and the jobs' execution rules, every
  # rule that fires when a count is below one among them) would page on every
  # first apply. The manifest marks those entries `reads_workload`; they exist
  # only with the gate on. Every other rule is active from the first apply.
  # The entries marked `reads_integrations_worker` also need the GitHub App:
  # without it there is no worker, and its silence is no alert (`004` D2).
  active = [
    for alert in local.manifest.alerts : alert
    if(var.workload_secrets_ready || !lookup(alert, "reads_workload", false)) &&
    (var.github_app_enabled || !lookup(alert, "reads_integrations_worker", false))
  ]

  scheduled = { for alert in local.active : alert.name => alert if alert.kind == "scheduled_query" }
  metric    = { for alert in local.active : alert.name => alert if alert.kind == "metric" }
}

# The environment's one action group (design D11, Q13): global, so no
# location (policy TAYZU_NET_006), and two email receivers whose addresses
# are sensitive variables, never committed (design D1, N5; policy
# TAYZU_MON_005).
resource "azurerm_monitor_action_group" "environment" {
  name                = var.action_group_name
  resource_group_name = var.resource_group_name
  short_name          = "tayzu-${substr(var.environment, 0, 4)}"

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

# One scheduled query rule (v2) per scheduled_query entry, keyed and named by
# the entry's name, over the environment's workspace (design D11; Q96, Q97).
# Q103: each query summarizes into a result column, which returns one row
# even on silence (0 for a `count()`), so the rule evaluates that column
# (`measure_column`) summed over the window, never the row count, and splits
# by the query's final `by` columns (`dimensions`). An entry whose threshold
# is per environment names the root variable in `threshold_variable` instead
# of a `threshold`, resolved from var.alert_thresholds (050 Q30).
resource "azurerm_monitor_scheduled_query_rules_alert_v2" "rule" {
  for_each = local.scheduled

  name                      = each.key
  resource_group_name       = var.resource_group_name
  location                  = var.location
  scopes                    = [var.log_analytics_workspace_id]
  severity                  = each.value.severity
  evaluation_frequency      = each.value.frequency
  window_duration           = each.value.window
  query_time_range_override = lookup(each.value, "query_time_range_override", null)

  criteria {
    query                   = file("${path.module}/../../alerts/${each.value.query}")
    time_aggregation_method = "Total"
    metric_measure_column   = each.value.measure_column
    operator                = each.value.operator
    threshold               = contains(keys(each.value), "threshold_variable") ? var.alert_thresholds[each.value.threshold_variable] : each.value.threshold

    dynamic "dimension" {
      for_each = lookup(each.value, "dimensions", [])
      content {
        name     = dimension.value
        operator = "Include"
        values   = ["*"]
      }
    }
  }

  action {
    action_groups = [azurerm_monitor_action_group.environment.id]
  }
}

# One metric alert per metric entry, keyed and named by the entry's name
# (design D11, Q44: platform health and the collector). The scope is the
# entry's `resource` when it names one (an app), else the one resource of its
# namespace's type, named by the root in var.metric_target_names. The id is
# built from the resource group's id, as the root builds its ids, so this
# module reads no other module's outputs.
resource "azurerm_monitor_metric_alert" "rule" {
  for_each = local.metric

  name                = each.key
  resource_group_name = var.resource_group_name
  scopes              = ["${var.resource_group_id}/providers/${each.value.metric_namespace}/${contains(keys(each.value), "resource") ? each.value.resource : var.metric_target_names[each.value.metric_namespace]}"]
  severity            = each.value.severity
  frequency           = each.value.frequency
  window_size         = each.value.window

  criteria {
    metric_namespace = each.value.metric_namespace
    metric_name      = each.value.metric_name
    aggregation      = each.value.aggregation
    operator         = each.value.operator
    threshold        = each.value.threshold

    dynamic "dimension" {
      for_each = lookup(each.value, "dimensions", [])
      content {
        name     = dimension.value.name
        operator = dimension.value.operator
        values   = dimension.value.values
      }
    }
  }

  action {
    action_group_id = azurerm_monitor_action_group.environment.id
  }
}
