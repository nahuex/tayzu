# The pins of 046 task 1.2 (docs/security/dependencies.md, "Infrastructure and
# CI tools (`046`)"): exact versions under the 14-day rule (ADR-0027 point 1).
# The provider hashes of every platform are in the committed .terraform.lock.hcl.
terraform {
  required_version = "1.13.9"

  required_providers {
    azurerm = {
      source  = "hashicorp/azurerm"
      version = "5.14.0"
    }
    azapi = {
      source  = "azure/azapi"
      version = "2.14.0"
    }
  }
}
