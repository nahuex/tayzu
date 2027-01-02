/**
 * Every route that changes something has a record in the audit log, or a written reason to have none
 * (015 task 2.5, design D2; ADR-0053). The routes come from the four committed API documents, which
 * `contract:check` keeps equal to the contracts, so a new route fails here until it is in one list.
 *
 * That each record is written is in the tests of each operation: `audit-records.int.test.ts` of the
 * catalog, and the ones of the workflows, the integrations and the identities.
 */
import { readdirSync, readFileSync } from 'node:fs';
import { fileURLToPath } from 'node:url';

import { describe, expect, it } from 'vitest';

const DOCUMENTS = new URL('../../../openapi/', import.meta.url);

/** The kinds of what each route records. */
const RECORDED: Readonly<Record<string, readonly string[]>> = {
  'appearance.set': ['appearance'],
  'blueprints.create': ['blueprint'],
  'blueprints.update': ['blueprint'],
  // What is deleted with it has its own records.
  'blueprints.delete': ['blueprint', 'blueprint_permissions', 'layout', 'saved_view', 'scorecard'],
  'blueprintPermissions.set': ['blueprint_permissions'],
  'entities.create': ['entity'],
  'entities.upsert': ['entity'],
  'entities.writeStatus': ['entity'],
  'entities.delete': ['entity'],
  'layouts.set': ['layout'],
  'layouts.reset': ['layout'],
  'scorecards.create': ['scorecard'],
  'scorecards.update': ['scorecard'],
  'scorecards.delete': ['scorecard'],
  'scorecardGroups.create': ['scorecard_group'],
  'scorecardGroups.update': ['scorecard_group'],
  'scorecardGroups.delete': ['scorecard_group'],
  'ruleExceptions.ask': ['rule_exception'],
  'ruleExceptions.approve': ['rule_exception'],
  'ruleExceptions.reject': ['rule_exception'],
  'ruleExceptions.revoke': ['rule_exception'],
  'ruleExceptions.withdraw': ['rule_exception'],
  'teams.create': ['team'],
  'teams.update': ['team'],
  'teams.delete': ['team', 'person'],
  'teams.addMember': ['person'],
  'teams.removeMember': ['person'],
  // Only the ones that everybody sees.
  'views.create': ['saved_view'],
  'views.update': ['saved_view'],
  'views.delete': ['saved_view'],
  'workflows.create': ['workflow'],
  'workflows.update': ['workflow'],
  'workflows.delete': ['workflow'],
  'workflowSecrets.set': ['workflow_secret'],
  'workflowSecrets.delete': ['workflow_secret'],
  'workflowSecrets.rotateSigningKey': ['workflow_signing_key'],
  'integrations.finishConnection': ['integration'],
  'integrations.updateMapping': ['integration'],
  'integrations.acceptDeletions': ['integration'],
  'integrations.disconnect': ['integration'],
  'identity.credentials.create': ['credential'],
  'identity.credentials.rotate': ['credential'],
  'identity.credentials.revoke': ['credential'],
  'identity.organization.delete': ['organization'],
  'identity.serviceAccounts.create': ['person', 'credential'],
  'identity.serviceAccounts.delete': ['person', 'credential'],
  // An invitation of the same person that waits is cancelled.
  'identity.users.create': ['person', 'invitation'],
  'identity.users.invite': ['invitation'],
  'identity.users.cancelInvitation': ['invitation'],
  'identity.users.resendInvitation': ['invitation'],
  'identity.users.setStatus': ['person', 'invitation'],
  'identity.users.linkSsoAccount': ['sso_account'],
  'identity.users.unlinkSsoAccount': ['sso_account'],
  'identity.users.resetMfa': ['second_factor'],
};

/** Why a route that is not a `GET` leaves no record. */
const EXEMPT: Readonly<Record<string, string>> = {
  'auditLog.list': 'It only reads',
  'blueprintPermissions.explain': 'It only reads',
  'entities.computed': 'It only reads',
  'entities.query': 'It only reads',
  'scorecards.levels': 'It only reads',
  'workflows.getForm': 'It only reads',
  'integrations.startConnection': 'Nothing is connected until it finishes, and then there is one',
  'integrations.sync': 'The runs of an integration have their own page, with who asked for each',
  'workflows.run': 'The runs of a workflow have their own page, with who launched each',
  'workflows.retryRun': 'It is in the page of the run',
  'workflows.cancelRun': 'It is in the page of the run',
  'workflowInputs.respond': 'The answer and who gave it are in the page of the run',
};

interface ApiDocument {
  readonly paths: Readonly<
    Record<string, Readonly<Record<string, { readonly operationId: string }>>>
  >;
}

interface SearchDocument {
  readonly paths: Readonly<
    Record<
      '/v1/audit-log/search',
      {
        readonly post: {
          readonly requestBody: {
            readonly content: Readonly<
              Record<
                'application/json',
                {
                  readonly schema: {
                    readonly properties: {
                      readonly kinds: { readonly items: { readonly enum: readonly string[] } };
                    };
                  };
                }
              >
            >;
          };
        };
      }
    >
  >;
}

const read = (name: string): unknown =>
  JSON.parse(readFileSync(fileURLToPath(new URL(name, DOCUMENTS)), 'utf8'));

const files = readdirSync(DOCUMENTS).filter((name) => name.endsWith('.openapi.json'));

const changing = files.flatMap((name) =>
  Object.values((read(name) as ApiDocument).paths).flatMap((methods) =>
    Object.entries(methods)
      .filter(([method]) => method !== 'get')
      .map(([, { operationId }]) => operationId),
  ),
);

/** The kinds that a search of the log takes. */
function kindsOfTheLog(): readonly string[] {
  const { paths } = read('catalog.openapi.json') as SearchDocument;
  return paths['/v1/audit-log/search'].post.requestBody.content['application/json'].schema
    .properties.kinds.items.enum;
}

describe('every route that changes something (015 task 2.5)', () => {
  it('is read from the four documents', () => {
    expect(files.sort()).toEqual([
      'catalog.openapi.json',
      'identity.openapi.json',
      'integrations.openapi.json',
      'workflows.openapi.json',
    ]);
  });

  it('has a record or a reason to have none, and only one of the two', () => {
    const listed = [...Object.keys(RECORDED), ...Object.keys(EXEMPT)];
    expect(listed.sort()).toEqual([...changing].sort());
  });

  it('records a kind that the log has, and every kind has a route', () => {
    const recorded = new Set(Object.values(RECORDED).flat());
    expect([...recorded].sort()).toEqual([...kindsOfTheLog()].sort());
  });
});
