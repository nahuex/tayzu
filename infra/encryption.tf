# State and plan encryption (design D2, Q30, Q41, Q46). OpenTofu 1.13.9's native
# azure_vault key provider wraps the data key with the environment's own RSA key
# in the bootstrap key vault (Key Vault Encrypt and Decrypt), and both state and
# plan files are enforced, with no fallback to plaintext. The vault and the key
# are inputs, never values in this file.
terraform {
  encryption {
    key_provider "azure_vault" "state" {
      vault_uri      = var.state_encryption_vault_uri
      vault_key_name = var.state_encryption_key_name
      key_length     = 32
    }

    method "aes_gcm" "state" {
      keys = key_provider.azure_vault.state
    }

    state {
      method   = method.aes_gcm.state
      enforced = true
    }

    plan {
      method   = method.aes_gcm.state
      enforced = true
    }
  }
}
