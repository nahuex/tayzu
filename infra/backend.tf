# Remote state in the bootstrap storage account (design D2, Q41), reached
# through Entra ID only: no access key and no SAS token. A partial
# configuration: the deployment workflow supplies storage_account_name and
# the environment's own container_name and key with -backend-config at
# `tofu init`, so each environment has one state container and one key.
terraform {
  backend "azurerm" {
    use_azuread_auth = true
  }
}
