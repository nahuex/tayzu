/** The fixed Cerbos resource kinds (002 design D7; `043` design D3 adds two, `045` design D6 one, `047` design D7 three, `004` design D9 one, `006` design D6 and D12 three, `055` design D2 one, `012` design D6 one, `057` design D5 one, `015` design D4 one). */
export const RESOURCE_KINDS = {
  catalogBlueprint: 'catalog_blueprint',
  catalogEntity: 'catalog_entity',
  team: 'team',
  user: 'user',
  serviceAccount: 'service_account',
  credential: 'credential',
  organization: 'organization',
  blueprintLayout: 'blueprint_layout',
  savedView: 'saved_view',
  organizationAppearance: 'organization_appearance',
  integration: 'integration',
  workflow: 'workflow',
  workflowRun: 'workflow_run',
  workflowSecret: 'workflow_secret',
  workflowInput: 'workflow_input',
  scorecard: 'scorecard',
  scorecardGroup: 'scorecard_group',
  scorecardException: 'scorecard_exception',
  auditLog: 'audit_log',
} as const;

export type ResourceKind = (typeof RESOURCE_KINDS)[keyof typeof RESOURCE_KINDS];
