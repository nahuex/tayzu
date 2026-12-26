variable "environment" {
  description = "The environment's name, sandbox or production: the action group's short name (design D1, D11)."
  type        = string
}

variable "location" {
  description = "The environment's region, var.region of the root, where the scheduled query rules live (design D1, Q3)."
  type        = string
}

variable "resource_group_name" {
  description = "The environment's resource group, which holds the action group and every rule (design D1)."
  type        = string
}

variable "resource_group_id" {
  description = "The environment's resource group id, from which the module builds each metric alert's scope (design D11)."
  type        = string
}

variable "action_group_name" {
  description = "The action group's name, the root's local.action_group_name, from which the root also builds the budget's contact group id (design D11; Q11, Q13)."
  type        = string
}

variable "owner_email" {
  description = "The platform owner's notification address, the root's var.alert_owner_email (design D11, Q13, N5). Never committed."
  type        = string
  sensitive   = true
}

variable "gsoc_email" {
  description = "The Visma GSOC channel's notification address, the root's var.alert_gsoc_email (design D11, Q13, N5). Never committed."
  type        = string
  sensitive   = true
}

variable "workload_secrets_ready" {
  description = "The root's var.workload_secrets_ready: a rule that reads an app or a job exists only when it is true (design D5, N10; Q104)."
  type        = bool
}

variable "log_analytics_workspace_id" {
  description = "The id of the environment's Log Analytics workspace, built by the root from local.workspace_name: the scope of every scheduled query rule (design D10, D11)."
  type        = string
}

variable "metric_target_names" {
  description = "The name of the one resource of each metric namespace a metric alert reads without naming its resource, keyed by namespace (design D11: platform health)."
  type        = map(string)
}

variable "alert_thresholds" {
  description = "The per-environment thresholds of the manifest entries that name one in `threshold_variable`, keyed by the root variable's name (`050` Q30)."
  type        = map(number)
}

variable "github_app_enabled" {
  description = "The root's var.github_app_enabled: a rule that reads the integrations worker exists only when it is true (`004` design D2, D11)."
  type        = bool
}
