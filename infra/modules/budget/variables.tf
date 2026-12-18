variable "environment" {
  description = "The environment's name, sandbox or production: the budget's name, unique per subscription, so that two environments may share one (design D11, D16)."
  type        = string
}

variable "amount" {
  description = "The monthly budget amount, the root's var.monthly_budget_amount (design D11, Q11, N5). Never committed."
  type        = number
  sensitive   = true
}

variable "action_group_id" {
  description = "The id of the environment's action group, built by the root from local.action_group_name: every notification's one contact group (design D11, Q13)."
  type        = string
}
