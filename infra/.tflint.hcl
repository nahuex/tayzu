# TFLint configuration of the infra check (design D2, Q24). The azurerm ruleset
# has no `source`: scripts/ci/infra-check.sh places the pinned plugin binary,
# verified by SHA-256, in TFLINT_PLUGIN_DIR, and nothing runs `tflint --init`
# (N15).
plugin "azurerm" {
  enabled = true
}
