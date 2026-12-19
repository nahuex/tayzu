# The self-test root of policy TAYZU_MON_004 (046 task 8.8, design D11; Q13,
# Q98): every scheduled query rule (v2) and every metric alert notifies
# exactly one action group of its own module. Read by
# apps/api/src/infra-monitoring.test.ts only; never applied, never part of
# infra/.
#
# The module "alerts" holds the shape the real tree takes: the action group
# beside the rules, the rules declared with a for_each over a manifest. The
# resources below grade one property each.

variable "region" {
  type = string
}

variable "workspace_id" {
  type = string
}

variable "target_id" {
  type = string
}

module "alerts" {
  source       = "./modules/alerts"
  location     = var.region
  workspace_id = var.workspace_id
  target_id    = var.target_id
}

resource "azurerm_monitor_action_group" "environment" {
  name                = "tayzu-fixture-alerts"
  resource_group_name = "rg"
  short_name          = "tayzu-fix"
}

resource "azurerm_monitor_action_group" "other" {
  name                = "tayzu-fixture-other"
  resource_group_name = "rg"
  short_name          = "tayzu-oth"
}

# ---------------------------------------------------------------------------
# Scheduled query rules (v2).
# ---------------------------------------------------------------------------

# One action naming the action group: passes.
resource "azurerm_monitor_scheduled_query_rules_alert_v2" "compliant" {
  name                 = "compliant"
  resource_group_name  = "rg"
  location             = var.region
  scopes               = [var.workspace_id]
  severity             = 2
  evaluation_frequency = "PT5M"
  window_duration      = "PT15M"

  criteria {
    query                   = "AppTraces | summarize Events = count()"
    time_aggregation_method = "Total"
    metric_measure_column   = "Events"
    operator                = "GreaterThan"
    threshold               = 0
  }

  action {
    action_groups = [azurerm_monitor_action_group.environment.id]
  }
}

# Enabled explicitly: passes.
resource "azurerm_monitor_scheduled_query_rules_alert_v2" "enabled_explicitly" {
  name                 = "enabled-explicitly"
  resource_group_name  = "rg"
  location             = var.region
  scopes               = [var.workspace_id]
  severity             = 2
  evaluation_frequency = "PT5M"
  window_duration      = "PT15M"
  enabled              = true

  criteria {
    query                   = "AppTraces | summarize Events = count()"
    time_aggregation_method = "Total"
    metric_measure_column   = "Events"
    operator                = "GreaterThan"
    threshold               = 0
  }

  action {
    action_groups = [azurerm_monitor_action_group.environment.id]
  }
}

# No action block: notifies no one, fails.
resource "azurerm_monitor_scheduled_query_rules_alert_v2" "no_action" {
  name                 = "no-action"
  resource_group_name  = "rg"
  location             = var.region
  scopes               = [var.workspace_id]
  severity             = 2
  evaluation_frequency = "PT5M"
  window_duration      = "PT15M"

  criteria {
    query                   = "AppTraces | summarize Events = count()"
    time_aggregation_method = "Total"
    metric_measure_column   = "Events"
    operator                = "GreaterThan"
    threshold               = 0
  }
}

# An action with no action group: fails.
resource "azurerm_monitor_scheduled_query_rules_alert_v2" "empty_action" {
  name                 = "empty-action"
  resource_group_name  = "rg"
  location             = var.region
  scopes               = [var.workspace_id]
  severity             = 2
  evaluation_frequency = "PT5M"
  window_duration      = "PT15M"

  criteria {
    query                   = "AppTraces | summarize Events = count()"
    time_aggregation_method = "Total"
    metric_measure_column   = "Events"
    operator                = "GreaterThan"
    threshold               = 0
  }

  action {
    custom_properties = { source = "fixture" }
  }
}

# Two action groups: not the one action group, fails.
resource "azurerm_monitor_scheduled_query_rules_alert_v2" "two_groups" {
  name                 = "two-groups"
  resource_group_name  = "rg"
  location             = var.region
  scopes               = [var.workspace_id]
  severity             = 2
  evaluation_frequency = "PT5M"
  window_duration      = "PT15M"

  criteria {
    query                   = "AppTraces | summarize Events = count()"
    time_aggregation_method = "Total"
    metric_measure_column   = "Events"
    operator                = "GreaterThan"
    threshold               = 0
  }

  action {
    action_groups = [
      azurerm_monitor_action_group.environment.id,
      azurerm_monitor_action_group.other.id,
    ]
  }
}

# A literal action group id, not a group of the module: fails.
resource "azurerm_monitor_scheduled_query_rules_alert_v2" "literal_group" {
  name                 = "literal-group"
  resource_group_name  = "rg"
  location             = var.region
  scopes               = [var.workspace_id]
  severity             = 2
  evaluation_frequency = "PT5M"
  window_duration      = "PT15M"

  criteria {
    query                   = "AppTraces | summarize Events = count()"
    time_aggregation_method = "Total"
    metric_measure_column   = "Events"
    operator                = "GreaterThan"
    threshold               = 0
  }

  action {
    action_groups = ["/subscriptions/s/resourceGroups/rg/providers/Microsoft.Insights/actionGroups/elsewhere"]
  }
}

# Disabled: notifies no one, fails.
resource "azurerm_monitor_scheduled_query_rules_alert_v2" "disabled" {
  name                 = "disabled"
  resource_group_name  = "rg"
  location             = var.region
  scopes               = [var.workspace_id]
  severity             = 2
  evaluation_frequency = "PT5M"
  window_duration      = "PT15M"
  enabled              = false

  criteria {
    query                   = "AppTraces | summarize Events = count()"
    time_aggregation_method = "Total"
    metric_measure_column   = "Events"
    operator                = "GreaterThan"
    threshold               = 0
  }

  action {
    action_groups = [azurerm_monitor_action_group.environment.id]
  }
}

# ---------------------------------------------------------------------------
# Metric alerts.
# ---------------------------------------------------------------------------

# One action naming the action group: passes.
resource "azurerm_monitor_metric_alert" "compliant" {
  name                = "compliant"
  resource_group_name = "rg"
  scopes              = [var.target_id]
  severity            = 2
  frequency           = "PT5M"
  window_size         = "PT15M"

  criteria {
    metric_namespace = "Microsoft.KeyVault/vaults"
    metric_name      = "Availability"
    aggregation      = "Average"
    operator         = "LessThan"
    threshold        = 99
  }

  action {
    action_group_id = azurerm_monitor_action_group.environment.id
  }
}

# No action block: fails.
resource "azurerm_monitor_metric_alert" "no_action" {
  name                = "no-action"
  resource_group_name = "rg"
  scopes              = [var.target_id]
  severity            = 2
  frequency           = "PT5M"
  window_size         = "PT15M"

  criteria {
    metric_namespace = "Microsoft.KeyVault/vaults"
    metric_name      = "Availability"
    aggregation      = "Average"
    operator         = "LessThan"
    threshold        = 99
  }
}

# Two action blocks: fails.
resource "azurerm_monitor_metric_alert" "two_actions" {
  name                = "two-actions"
  resource_group_name = "rg"
  scopes              = [var.target_id]
  severity            = 2
  frequency           = "PT5M"
  window_size         = "PT15M"

  criteria {
    metric_namespace = "Microsoft.KeyVault/vaults"
    metric_name      = "Availability"
    aggregation      = "Average"
    operator         = "LessThan"
    threshold        = 99
  }

  action {
    action_group_id = azurerm_monitor_action_group.environment.id
  }

  action {
    action_group_id = azurerm_monitor_action_group.other.id
  }
}

# A literal action group id: fails.
resource "azurerm_monitor_metric_alert" "literal_group" {
  name                = "literal-group"
  resource_group_name = "rg"
  scopes              = [var.target_id]
  severity            = 2
  frequency           = "PT5M"
  window_size         = "PT15M"

  criteria {
    metric_namespace = "Microsoft.KeyVault/vaults"
    metric_name      = "Availability"
    aggregation      = "Average"
    operator         = "LessThan"
    threshold        = 99
  }

  action {
    action_group_id = "/subscriptions/s/resourceGroups/rg/providers/Microsoft.Insights/actionGroups/elsewhere"
  }
}

# Disabled: fails.
resource "azurerm_monitor_metric_alert" "disabled" {
  name                = "disabled"
  resource_group_name = "rg"
  scopes              = [var.target_id]
  severity            = 2
  frequency           = "PT5M"
  window_size         = "PT15M"
  enabled             = false

  criteria {
    metric_namespace = "Microsoft.KeyVault/vaults"
    metric_name      = "Availability"
    aggregation      = "Average"
    operator         = "LessThan"
    threshold        = 99
  }

  action {
    action_group_id = azurerm_monitor_action_group.environment.id
  }
}
