/** The fixed Cerbos resource kinds (002 design D7; `043` design D3 adds two, `045` design D6 one, `047` design D7 three, `004` design D9 one). */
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
} as const;

export type ResourceKind = (typeof RESOURCE_KINDS)[keyof typeof RESOURCE_KINDS];
