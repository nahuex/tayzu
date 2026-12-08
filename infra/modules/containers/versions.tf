# The providers this module uses; the versions are pinned by the root
# (infra/versions.tf).
terraform {
  required_providers {
    azurerm = {
      source = "hashicorp/azurerm"
    }
    azapi = {
      source = "azure/azapi"
    }
  }
}
