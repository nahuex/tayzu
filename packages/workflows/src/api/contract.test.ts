/**
 * Tasks 4.7 and 7.2 of 006-workflow-engine-core: the contract of the workflows, their runs and their
 * secrets (design D12). It has the same parts as the contract of the integrations, and its document
 * is `openapi/workflows.openapi.json`.
 */
import { existsSync, mkdtempSync, readFileSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { basename, join } from 'node:path';
import { fileURLToPath } from 'node:url';

import { describe, expect, it } from 'vitest';

import { checkContract, generateOpenApiDocument, OPENAPI_DOCUMENT_PATH } from './contract.js';

/** The table of design D12, with 055 (design D2) and 007 (design D4 to D6): operation, method, path and high risk. */
const OPERATIONS = [
  ['workflows.list', 'get', '/v1/workflows', false],
  ['workflows.get', 'get', '/v1/workflows/{workflow}', false],
  ['workflows.create', 'post', '/v1/workflows', true],
  ['workflows.update', 'put', '/v1/workflows/{workflow}', true],
  ['workflows.delete', 'delete', '/v1/workflows/{workflow}', true],
  ['workflows.run', 'post', '/v1/workflows/{workflow}/runs', false],
  ['workflows.getForm', 'post', '/v1/workflows/{workflow}/triggers/{trigger}/form', false],
  ['workflows.listRuns', 'get', '/v1/workflow-runs', false],
  ['workflows.getRun', 'get', '/v1/workflow-runs/{run}', false],
  ['workflows.cancelRun', 'post', '/v1/workflow-runs/{run}/cancellation', false],
  ['workflows.retryRun', 'post', '/v1/workflow-runs/{run}/attempts', false],
  ['workflows.listRunLogs', 'get', '/v1/workflow-runs/{run}/logs', false],
  [
    'workflows.listEntityRuns',
    'get',
    '/v1/blueprints/{blueprint}/entities/{entity}/workflow-runs',
    false,
  ],
  ['workflowSecrets.list', 'get', '/v1/workflow-secrets', false],
  ['workflowSecrets.set', 'put', '/v1/workflow-secrets/{name}', true],
  ['workflowSecrets.delete', 'delete', '/v1/workflow-secrets/{name}', true],
  ['workflowSecrets.rotateSigningKey', 'post', '/v1/workflow-signing-key', true],
  ['workflowInputs.list', 'get', '/v1/workflow-inputs', false],
  ['workflowInputs.respond', 'post', '/v1/workflow-inputs/{request}/responses', false],
] as const;

interface Parameter {
  readonly name: string;
  readonly in: string;
}
interface Operation {
  readonly operationId?: string;
  readonly parameters?: readonly Parameter[];
  readonly requestBody?: {
    readonly content: Record<string, { readonly schema: { readonly properties?: object } }>;
  };
  readonly responses?: Record<string, unknown>;
  readonly 'x-tayzu-risk'?: string;
}
interface Document {
  readonly paths: Record<string, Record<string, Operation>>;
}

const generate = async (): Promise<Document> =>
  JSON.parse(JSON.stringify(await generateOpenApiDocument())) as Document;

const operationsOf = ({ paths }: Document) =>
  Object.entries(paths).flatMap(([path, item]) =>
    Object.entries(item).map(([method, operation]) => ({ path, method, operation })),
  );

/** Every field that a caller can send, wherever it goes. */
function inputsOf({ parameters = [], requestBody }: Operation): string[] {
  const body = requestBody?.content['application/json']?.schema.properties ?? {};
  return [...parameters.map(({ name }) => name), ...Object.keys(body)].sort();
}

function writeDocument(document: unknown): string {
  const path = join(mkdtempSync(join(tmpdir(), 'workflows-contract-')), 'copy.openapi.json');
  writeFileSync(path, JSON.stringify(document));
  return path;
}

describe('the contract of the workflows (tasks 4.7 and 7.2, design D12)', () => {
  it('has exactly these operations, with their routes, methods and risk', async () => {
    const found = operationsOf(await generate()).map(({ path, method, operation }) => [
      operation.operationId,
      method,
      path,
      operation['x-tayzu-risk'] === 'high',
    ]);
    const byName = (a: readonly unknown[], b: readonly unknown[]) =>
      String(a[0]).localeCompare(String(b[0]));
    expect(found.sort(byName)).toEqual([...OPERATIONS].sort(byName));
  });

  it('takes only what each operation needs, and never who calls or for which tenant', async () => {
    const inputs = Object.fromEntries(
      operationsOf(await generate()).map(({ operation }) => [
        String(operation.operationId),
        inputsOf(operation),
      ]),
    );
    expect(inputs).toEqual({
      'workflows.list': ['cursor', 'offeredFor', 'workflow'],
      'workflows.get': ['workflow'],
      'workflows.create': ['definition'],
      'workflows.update': ['definition', 'expectedVersion', 'workflow'],
      'workflows.delete': ['workflow'],
      'workflows.run': ['inputs', 'trigger', 'workflow'],
      'workflows.getForm': ['inputs', 'trigger', 'workflow'],
      'workflows.listRuns': [
        'cursor',
        'from',
        'mine',
        'pageSize',
        'state',
        'to',
        'triggerType',
        'workflow',
      ],
      'workflows.getRun': ['run'],
      'workflows.cancelRun': ['run'],
      'workflows.retryRun': ['run'],
      'workflows.listRunLogs': ['cursor', 'run'],
      'workflows.listEntityRuns': ['blueprint', 'entity'],
      'workflowSecrets.list': [],
      'workflowSecrets.set': ['name', 'value'],
      'workflowSecrets.delete': ['name'],
      'workflowSecrets.rotateSigningKey': [],
      'workflowInputs.list': [],
      'workflowInputs.respond': ['button', 'inputs', 'request'],
    });
  });

  it('no answer about a secret has a value', async () => {
    const secrets = operationsOf(await generate()).filter(({ operation }) =>
      operation.operationId?.startsWith('workflowSecrets.'),
    );
    expect(secrets).toHaveLength(4);
    for (const { operation } of secrets) {
      const answer = operation.responses?.['200'];
      expect(answer, operation.operationId).toBeDefined();
      expect(JSON.stringify(answer), operation.operationId).not.toContain('"value"');
    }
  });

  it('has no body in a read or a deletion', async () => {
    for (const { method, operation } of operationsOf(await generate())) {
      if (method === 'get' || method === 'delete') {
        expect(operation.requestBody, operation.operationId).toBeUndefined();
      }
    }
  });
});

describe('contract:check of the workflows (task 4.7)', () => {
  it('passes with the committed document', async () => {
    expect(basename(OPENAPI_DOCUMENT_PATH)).toBe('workflows.openapi.json');
    expect(await checkContract()).toEqual({ ok: true, reasons: [] });
  });

  it('fails when the risk of an operation is not the committed one', async () => {
    const document = await generate();
    const path = document.paths['/v1/workflows/{workflow}'];
    const changed = {
      ...document,
      paths: {
        ...document.paths,
        '/v1/workflows/{workflow}': {
          ...path,
          delete: { ...path?.['delete'], 'x-tayzu-risk': undefined },
        },
      },
    };

    const same = await checkContract({ committedDocumentPath: writeDocument(document) });
    expect(same).toEqual({ ok: true, reasons: [] });
    const drifted = await checkContract({ committedDocumentPath: writeDocument(changed) });
    expect(drifted.ok).toBe(false);
    expect(drifted.reasons).not.toEqual([]);
  });

  it('is a script of the package, so `pnpm contract:check` runs it', () => {
    const root = fileURLToPath(new URL('../../', import.meta.url));
    const { scripts } = JSON.parse(readFileSync(join(root, 'package.json'), 'utf8')) as {
      scripts: Record<string, string>;
    };
    for (const name of ['contract:check', 'contract:generate']) {
      const file = /^tsx (\S+\.ts)$/.exec(scripts[name] ?? '')?.[1];
      expect(file, name).toBeDefined();
      expect(existsSync(join(root, file ?? '')), name).toBe(true);
    }
  });
});
