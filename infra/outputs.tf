output "environment" {
  description = "Name of the environment this root was applied to, read by the deployment workflow (design D1, Q2)."
  value       = var.environment
}

output "region" {
  description = "The one Azure region of every resource of the environment (design D1, Q3, Q53)."
  value       = var.region
}

output "workload_secrets_ready" {
  description = "Whether the secret-scoped vault assignments, apps and jobs are part of this apply (design D5, N10)."
  value       = var.workload_secrets_ready
}

output "activity_log_export_enabled" {
  description = "Whether the subscription Activity Log is exported to the environment's workspace (design D10, Q35, Q45)."
  value       = var.activity_log_export_enabled
}
