variable "environment" {
  description = "The environment's name, sandbox or production: the Activity Log diagnostic setting's name, unique per subscription, so that two environments may share one (design D10, D16; Q45)."
  type        = string
}

variable "activity_log_export_enabled" {
  description = "Exports the subscription Activity Log to the environment's workspace, the root's var.activity_log_export_enabled; false when a Visma landing-zone export replaces it (design D10; Q35, Q45)."
  type        = bool
}

variable "defender_plans_enabled" {
  description = "Turns on the four Defender for Cloud plans, the root's var.defender_plans_enabled; false when Visma's landing zone already manages Defender or both environments share one subscription (design D16; Q35)."
  type        = bool
}

variable "log_analytics_workspace_id" {
  description = "The id of the environment's Log Analytics workspace, built by the root from local.workspace_name, where the Activity Log lands in AzureActivity (design D10; Q45)."
  type        = string
}
