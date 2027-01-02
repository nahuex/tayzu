import { describe, expect, it } from 'vitest';

import { RESOURCE_KINDS } from './resource-kinds.js';

/** `043` task 5.1 (design D3): the two new Cerbos resource kinds exist. */
describe('RESOURCE_KINDS', () => {
  it('has the service_account kind', () => {
    expect(RESOURCE_KINDS).toHaveProperty('serviceAccount', 'service_account');
  });

  it('has the credential kind', () => {
    expect(RESOURCE_KINDS).toHaveProperty('credential', 'credential');
  });

  /** `045` task 3.1 (design D6): `organization.delete` is authorized on its own kind. */
  it('has the organization kind', () => {
    expect(RESOURCE_KINDS).toHaveProperty('organization', 'organization');
  });

  /** `047-catalog-ui-customization` task 5.5 (design D7): the three customization resources. */
  it.each([
    ['blueprintLayout', 'blueprint_layout'],
    ['savedView', 'saved_view'],
    ['organizationAppearance', 'organization_appearance'],
  ])('has the %s kind, %s', (key, kind) => {
    expect(RESOURCE_KINDS).toHaveProperty(key, kind);
  });

  /** `004-integrations-sdk-core` task 2.5 (design D9): the operations of the integrations. */
  it('has the integration kind', () => {
    expect(RESOURCE_KINDS).toHaveProperty('integration', 'integration');
  });

  /** `006-workflow-engine-core` task 2.6 (design D6, D11): the operations of the workflows. */
  it.each([
    ['workflow', 'workflow'],
    ['workflowRun', 'workflow_run'],
    ['workflowSecret', 'workflow_secret'],
  ])('has the %s kind, %s', (key, kind) => {
    expect(RESOURCE_KINDS).toHaveProperty(key, kind);
  });

  /** `055-workflow-approvals-and-composition` task 4.3 (design D2): what a run asks to people. */
  it('has the workflowInput kind, workflow_input', () => {
    expect(RESOURCE_KINDS).toHaveProperty('workflowInput', 'workflow_input');
  });

  /** `012-scorecards-core` task 3.1 (design D6): the scorecards of a blueprint. */
  it('has the scorecard kind', () => {
    expect(RESOURCE_KINDS).toHaveProperty('scorecard', 'scorecard');
  });

  /** `013-scorecards-integrations-and-groups` task 3.2 (design D6): the groups of scorecards. */
  it('has the scorecard group kind', () => {
    expect(RESOURCE_KINDS).toHaveProperty('scorecardGroup', 'scorecard_group');
  });

  /** `057-scorecard-deadlines` task 4.2 (design D5): more time for a rule of an entity. */
  it('has the scorecard exception kind', () => {
    expect(RESOURCE_KINDS).toHaveProperty('scorecardException', 'scorecard_exception');
  });

  it('keeps the four existing kinds', () => {
    expect(RESOURCE_KINDS.catalogBlueprint).toBe('catalog_blueprint');
    expect(RESOURCE_KINDS.catalogEntity).toBe('catalog_entity');
    expect(RESOURCE_KINDS.team).toBe('team');
    expect(RESOURCE_KINDS.user).toBe('user');
  });

  /** `015-platform-admin-audit-log` task 3.2 (design D4): one resource for each organization. */
  it('has the audit_log kind', () => {
    expect(RESOURCE_KINDS).toHaveProperty('auditLog', 'audit_log');
  });
});
