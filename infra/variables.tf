variable "state_encryption_vault_uri" {
  description = "URI of the bootstrap key vault that holds the state-encryption key (design D2)."
  type        = string
}

variable "state_encryption_key_name" {
  description = "Name of the environment's own RSA state-encryption key in the bootstrap key vault (design D2, Q41)."
  type        = string
}

variable "environment" {
  description = "Name of the environment this root is applied to, one variables file each (design D1, Q2)."
  type        = string

  validation {
    condition     = contains(["sandbox", "production"], var.environment)
    error_message = "The environment must be sandbox or production (design D1, Q2)."
  }
}

variable "region" {
  description = "The one Azure region of every resource of the environment (design D1, Q3, Q53)."
  type        = string

  validation {
    condition     = contains(["northeurope"], var.region)
    error_message = "The region must be one of the allowed regions: northeurope (design D1, Q53)."
  }
}

variable "workload_secrets_ready" {
  description = "Creates the secret-scoped vault assignments, apps and jobs once the secret values are set; false on the first apply (design D5, N10)."
  type        = bool
  default     = false
}

variable "defender_plans_enabled" {
  description = "Turns on the Defender for Cloud plans for Key Vault, open-source relational databases, Resource Manager and storage at subscription scope; 049 sets it to false when Visma's landing zone already manages Defender or both environments share one subscription (design D16; Q35)."
  type        = bool
  default     = true
}

variable "activity_log_export_enabled" {
  description = "Exports the subscription Activity Log to the environment's workspace (design D10, Q35, Q45)."
  type        = bool
  default     = true
}

variable "public_host_name" {
  description = "The API's public host name, a Visma-owned subdomain: the Front Door custom domain and the name of its Azure DNS zone, which the human delegates in 049 (design D1, D3). Never committed: supplied in 049 as TF_VAR_public_host_name."
  type        = string

  validation {
    condition     = can(regex("^([a-z0-9]([a-z0-9-]{0,61}[a-z0-9])?[.])+[a-z]{2,63}$", var.public_host_name))
    error_message = "The public host name must be a lowercase DNS name with at least two labels (design D3)."
  }
}

variable "mount_identity_routes" {
  description = "Mounts the API's identity routes (MOUNT_IDENTITY_ROUTES). Off by default; 049 turns it on in the sandbox during the rehearsal and in production as the last step of the release checklist, never in a committed variables file (design D6, D14; Q18)."
  type        = bool
  default     = false
}

variable "purge_job_enabled" {
  description = "Turns on the purge job's daily schedule. Off by default and in both environment files; 049 turns it on only after C5 and the first warning run (design D6, H2; Q87)."
  type        = bool
  default     = false
}

variable "visma_connect_discovery_url" {
  description = "The Visma Connect OIDC discovery document's URL, the API's VISMA_CONNECT_DISCOVERY_URL (design D1, D6). Never committed: supplied in 049 as TF_VAR_visma_connect_discovery_url."
  type        = string

  validation {
    condition     = can(regex("^https://[^/?#[:space:]]+", var.visma_connect_discovery_url))
    error_message = "The Visma Connect discovery URL must be an absolute https URL (design D6)."
  }
}

variable "visma_connect_client_id" {
  description = "The Visma Connect OAuth client id, the API's VISMA_CONNECT_CLIENT_ID (design D1, D6). Never committed: supplied in 049 as TF_VAR_visma_connect_client_id."
  type        = string

  validation {
    condition     = length(var.visma_connect_client_id) > 0
    error_message = "The Visma Connect client id must not be empty (design D1)."
  }
}

variable "waf_global_rate_limit_threshold" {
  description = "Requests per minute per address that the WAF's global rate-limit rule allows (design D3, Q34); tuned in 049 under load."
  type        = number

  validation {
    condition     = var.waf_global_rate_limit_threshold > 0 && floor(var.waf_global_rate_limit_threshold) == var.waf_global_rate_limit_threshold
    error_message = "The global rate-limit threshold must be a positive whole number of requests per minute (design D3, Q34)."
  }
}

variable "waf_assets_rate_limit_threshold" {
  description = "Requests per minute per address that the WAF's rate-limit rule of the hashed assets and root build files allows, stricter than the global rule (design D3, Q34); tuned in 049 under load."
  type        = number

  validation {
    condition     = var.waf_assets_rate_limit_threshold > 0 && floor(var.waf_assets_rate_limit_threshold) == var.waf_assets_rate_limit_threshold
    error_message = "The assets rate-limit threshold must be a positive whole number of requests per minute (design D3, Q34)."
  }

  validation {
    condition     = var.waf_assets_rate_limit_threshold < var.waf_global_rate_limit_threshold
    error_message = "The assets rate-limit threshold must be lower than the global one (design D3, Q34)."
  }
}

variable "database_high_availability_enabled" {
  description = "Same-zone high availability of the database server, on in production only (design D1, D4; Q7, Q53)."
  type        = bool
}

variable "api_max_replicas" {
  description = "The API app's replica ceiling, 3 in production and 2 in the sandbox; it always runs one replica at least (design D1, D6; Q33)."
  type        = number

  validation {
    condition     = var.api_max_replicas >= 1 && floor(var.api_max_replicas) == var.api_max_replicas
    error_message = "The API replica ceiling must be a positive whole number of replicas (design D6, Q33)."
  }
}

variable "operator_group_object_id" {
  description = "Object id of the PIM operator group, the database's Entra administrator and the only group granted Cloud Shell (design D4, D17; Q72). Never committed: supplied in 049 as TF_VAR_operator_group_object_id."
  type        = string

  validation {
    condition     = length(var.operator_group_object_id) > 0
    error_message = "The operator group object id must not be empty (design D4, Q72)."
  }
}

variable "release_identity_principal_id" {
  description = "Principal id of the pipeline's federated release identity, created in the bootstrap: the one principal with AcrPush on the registry (design D5; Q46, Q75, Q76). Never committed: supplied in 049 as TF_VAR_release_identity_principal_id."
  type        = string

  validation {
    condition     = length(var.release_identity_principal_id) > 0
    error_message = "The release identity principal id must not be empty (design D5, Q76)."
  }
}

variable "maintenance_identity_principal_id" {
  description = "Principal id of the maintenance workflow's federated identity, created in the bootstrap: the principal of the job-start role (design D5; Q75, Q76). Never committed: supplied in 049 as TF_VAR_maintenance_identity_principal_id."
  type        = string

  validation {
    condition     = length(var.maintenance_identity_principal_id) > 0
    error_message = "The maintenance identity principal id must not be empty (design D5, Q76)."
  }
}

variable "container_instance_principal_object_id" {
  description = "Object id of the tenant's Azure Container Instance service principal, which runs Cloud Shell's containers in the VNET: Network Contributor on the VNET and the network profile and Contributor on the relay (design D17, Q79). Never committed: supplied in 049 as TF_VAR_container_instance_principal_object_id, read with az ad sp list --display-name 'Azure Container Instance'."
  type        = string

  validation {
    condition     = length(var.container_instance_principal_object_id) > 0
    error_message = "The Azure Container Instance principal object id must not be empty (design D17, Q79)."
  }
}

variable "database_administrator_password" {
  description = "The database server administrator's password, sent through the write-only argument and never stored in the state or the plan (design D2, D4; Q41). Null by default, so the plan runs without it and the plan identity never sees it; only the apply receives it, as TF_VAR_database_administrator_password from a secret of the deploy-<env> GitHub environment, which the operator generates in Cloud Shell with openssl rand and sets with gh secret set, never pasting it (Q74, N22). Never committed."
  type        = string
  ephemeral   = true
  sensitive   = true
  default     = null
}

variable "alert_owner_email" {
  description = "The platform owner's notification address, one of the action group's two email receivers (design D1, D11; Q13, N5). Never committed: supplied in 049 as TF_VAR_alert_owner_email."
  type        = string
  sensitive   = true
}

variable "alert_gsoc_email" {
  description = "The Visma GSOC channel's notification address, the action group's other email receiver (design D1, D11; Q13, N5). Never committed: supplied in 049 as TF_VAR_alert_gsoc_email."
  type        = string
  sensitive   = true
}

variable "monthly_budget_amount" {
  description = "The subscription's monthly consumption budget, in the billing currency, whose 50, 80 and 100 % actual and 100 % forecast notifications go to the action group (design D1, D11; Q11, N5). Never committed: supplied in 049 as TF_VAR_monthly_budget_amount."
  type        = number
  sensitive   = true
}

variable "application_image" {
  description = "The application image (Dockerfile) the API app and every job are created with, as <registry>/<repository>@sha256:<digest> (design D9; Q116). OpenTofu uses it only at creation; the release rolls the image afterwards. Null by default: only the deployment workflow sets it, as TF_VAR_application_image, from the images job's digest on a dispatch or the running or master-tag digest on a pull request. Never committed."
  type        = string
  default     = null

  validation {
    condition     = var.application_image == null || can(regex("^[a-z0-9]+\\.azurecr\\.io/[a-z0-9-]+@sha256:[0-9a-f]{64}$", var.application_image))
    error_message = "The image must be a registry digest reference, <registry>.azurecr.io/<repository>@sha256:<64 hex> (Q116)."
  }
}

variable "cerbos_image" {
  description = "The Cerbos sidecar image (config/cerbos/Dockerfile) the API app is created with, as <registry>/<repository>@sha256:<digest> (design D9; Q116). OpenTofu uses it only at creation; the release rolls the image afterwards. Null by default: only the deployment workflow sets it, as TF_VAR_cerbos_image, from the images job's digest on a dispatch or the running or master-tag digest on a pull request. Never committed."
  type        = string
  default     = null

  validation {
    condition     = var.cerbos_image == null || can(regex("^[a-z0-9]+\\.azurecr\\.io/[a-z0-9-]+@sha256:[0-9a-f]{64}$", var.cerbos_image))
    error_message = "The image must be a registry digest reference, <registry>.azurecr.io/<repository>@sha256:<64 hex> (Q116)."
  }
}

variable "otel_collector_image" {
  description = "The collector image (config/otel-collector/Dockerfile) the collector app is created with, as <registry>/<repository>@sha256:<digest> (design D9; Q116). OpenTofu uses it only at creation; the release rolls the image afterwards. Null by default: only the deployment workflow sets it, as TF_VAR_otel_collector_image, from the images job's digest on a dispatch or the running or master-tag digest on a pull request. Never committed."
  type        = string
  default     = null

  validation {
    condition     = var.otel_collector_image == null || can(regex("^[a-z0-9]+\\.azurecr\\.io/[a-z0-9-]+@sha256:[0-9a-f]{64}$", var.otel_collector_image))
    error_message = "The image must be a registry digest reference, <registry>.azurecr.io/<repository>@sha256:<64 hex> (Q116)."
  }
}
