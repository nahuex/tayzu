variable "location" {
  description = "The environment's one region, the root's var.region (design D1; policy TAYZU_NET_006)."
  type        = string
}

variable "resource_group_name" {
  description = "The environment's resource group, created by the bootstrap (Q69)."
  type        = string
}

variable "infrastructure_subnet_id" {
  description = "The Container Apps infrastructure subnet of the network module (design D3, Q70)."
  type        = string
}

variable "workload_secrets_ready" {
  description = "Creates the apps once their secret values are set; false on the first apply (design D5, N10)."
  type        = bool
}

variable "api_image" {
  description = "The application image the API app's first revision starts from; the release replaces it by digest (design D6, D9)."
  type        = string
  default     = null
}

variable "cerbos_image" {
  description = "The Cerbos sidecar image (config/cerbos/Dockerfile) the API app's first revision starts from; the release replaces it by digest (design D6, D7, D9)."
  type        = string
  default     = null
}

variable "otel_collector_image" {
  description = "The collector image (config/otel-collector/Dockerfile) the collector app's first revision starts from; the release replaces it by digest (design D6, D8, D9)."
  type        = string
  default     = null
}

variable "api_max_replicas" {
  description = "The API app's replica ceiling, the root's per-environment api_max_replicas (design D1, D6; Q33)."
  type        = number
}

variable "environment" {
  description = "The environment's name, sandbox or production: OTEL_RESOURCE_ATTRIBUTES' deployment.environment.name (design D6)."
  type        = string
}

variable "workload_identities" {
  description = "Each workload's user-assigned identity from the identities module, keyed by workload: id and client_id (design D5)."
  type = map(object({
    id        = string
    client_id = string
  }))
}

variable "registry_login_server" {
  description = "The registry the workloads pull from with their identities (design D5, Q39)."
  type        = string
}

variable "vault_uri" {
  description = "The Key Vault's URI, https://<vault name>.vault.azure.net/, the base of every versionless secret reference (design D4)."
  type        = string
}

variable "job_image" {
  description = "The application image the jobs' first definitions start from; the release replaces it by digest (design D6, D7, D9)."
  type        = string
  default     = null
}

variable "email_sender_address" {
  description = "The sender address, EMAIL_SENDER_ADDRESS of the API and of the jobs that send email (design D6), built by the root from its email locals (design D5). While null, such a workload fails its precondition."
  type        = string
  default     = null
}

variable "smtp_host" {
  description = "The SMTP relay's host name, SMTP_HOST of the API and of the warning job, from the root (`050` D8). While null, such a workload fails its precondition."
  type        = string
  default     = null
}

variable "smtp_port" {
  description = "The SMTP relay's submission port, SMTP_PORT of the API and of the warning job, from the root: 587 or 465 (`050` D3, D8). While null, such a workload fails its precondition."
  type        = number
  default     = null
}

variable "email_recipient_domain_allowlist" {
  description = "The recipient domains the email workloads may send to, joined by commas into EMAIL_RECIPIENT_DOMAIN_ALLOWLIST, from the root (`050` D8, Q15). An empty list is passed as an empty value; the sandbox's plan fails with it once workload_secrets_ready is on."
  type        = list(string)
  default     = []
  nullable    = false
}

variable "public_host_name" {
  description = "The root's public host name: the one origin of the API's BETTER_AUTH_URL, ALLOWED_ORIGINS and both link bases (design D3, D6)."
  type        = string
}

variable "infrastructure_subnet_cidr" {
  description = "The infrastructure subnet's address range, the API's TRUST_PROXY_CIDRS: the environment's ingress is the second trusted hop (design D3, Q25)."
  type        = string
}

variable "visma_connect_discovery_url" {
  description = "The Visma Connect OIDC discovery URL, the API's VISMA_CONNECT_DISCOVERY_URL (design D1, D6)."
  type        = string
}

variable "visma_connect_client_id" {
  description = "The Visma Connect OAuth client id, the API's VISMA_CONNECT_CLIENT_ID (design D1, D6)."
  type        = string
}

variable "mount_identity_routes" {
  description = "Mounts the API's identity routes, MOUNT_IDENTITY_ROUTES; the root's per-environment switch, off by default (design D6, Q18)."
  type        = bool
}

variable "password_reset_min_response_ms" {
  description = "The password-reset request route's minimum response time in milliseconds, PASSWORD_RESET_MIN_RESPONSE_MS, from the root (`049` D3)."
  type        = number
}

variable "purge_job_enabled" {
  description = "Turns the purge job's manifest schedule into its schedule trigger; while false the job has a manual trigger nothing starts (design D6, H2; Q87)."
  type        = bool
  default     = false
}

variable "maintenance_identity_principal_id" {
  description = "Principal id of the maintenance workflow's federated identity, created in the bootstrap: the only principal of the job-start role, assigned at the three maintenance jobs (design D5, C4 item 4; Q75, Q76)."
  type        = string
}

variable "release_identity_principal_id" {
  description = "Principal id of the pipeline's federated release identity, created in the bootstrap: the one principal of the release role, assigned at the two apps, the eight jobs and, with the GitHub App, the integrations worker, and of the migration starter role, assigned at tayzu-migrate; its AcrPush is the identities module's (design D5, D9; Q46, Q76, Q91)."
  type        = string
}

variable "log_analytics_workspace_id" {
  description = "The environment's Log Analytics workspace, built by the root from local.workspace_name, where the Container Apps environment's diagnostic setting sends its console and system logs; the environment itself never names it (design D10; Q41, Q45; policy TAYZU_MON_003)."
  type        = string
}

variable "orphan_check_workspace_id" {
  description = "The environment's Log Analytics workspace customer id (its workspace_id, not its resource id), the orphan-marker check's ORPHAN_CHECK_WORKSPACE_ID; the root passes the monitoring module's workspace_customer_id output (design D19; Q96, Q101)."
  type        = string
}

variable "github_app_enabled" {
  description = "The environment has the GitHub App: creates the integrations worker and its release assignment, and gives the API the App's variables (`004` design D2, D11)."
  type        = bool
}

variable "github_app_id" {
  description = "The GitHub App's id, GITHUB_APP_ID of the API and of the integrations worker, from the root (`004` design D11)."
  type        = string
}

variable "github_app_slug" {
  description = "The GitHub App's slug, the API's GITHUB_APP_SLUG, from the root (`004` design D2)."
  type        = string
}

variable "github_app_client_id" {
  description = "The GitHub App's OAuth client id, the API's GITHUB_APP_CLIENT_ID, from the root (`004` design D2)."
  type        = string
}
