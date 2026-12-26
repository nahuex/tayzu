/**
 * Task 7.7 of 004-integrations-sdk-core: the contract of the nine operations (design D9). It has the
 * same parts as the contract of the catalog, and its document is `openapi/integrations.openapi.json`.
 */
import { existsSync, mkdtempSync, readFileSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { basename, join } from 'node:path';
import { fileURLToPath } from 'node:url';

import { describe, expect, it } from 'vitest';

import { checkContract, generateOpenApiDocument, OPENAPI_DOCUMENT_PATH } from './contract.js';

/** The table of design D9: operation, method, path and high risk. */
const OPERATIONS = [
  ['integrations.list', 'get', '/v1/integrations', false],
  ['integrations.get', 'get', '/v1/integrations/{integration}', false],
  ['integrations.startConnection', 'post', '/v1/integrations/github/connection', true],
  ['integrations.finishConnection', 'post', '/v1/integrations/github/connection/finish', false],
  ['integrations.updateMapping', 'put', '/v1/integrations/{integration}/mapping', true],
  ['integrations.sync', 'post', '/v1/integrations/{integration}/runs', false],
  [
    'integrations.acceptDeletions',
    'post',
    '/v1/integrations/{integration}/runs/accept-deletions',
    true,
  ],
  ['integrations.listRuns', 'get', '/v1/integrations/{integration}/runs', false],
  ['integrations.disconnect', 'delete', '/v1/integrations/{integration}', true],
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
  const path = join(mkdtempSync(join(tmpdir(), 'integrations-contract-')), 'copy.openapi.json');
  writeFileSync(path, JSON.stringify(document));
  return path;
}

describe('the contract of the integrations (task 7.7, design D9)', () => {
  it('has exactly the nine operations, with their routes, methods and risk', async () => {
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
      'integrations.list': [],
      'integrations.get': ['integration'],
      'integrations.startConnection': [],
      'integrations.finishConnection': ['code', 'installationId', 'state'],
      'integrations.updateMapping': ['expectedVersion', 'integration', 'mapping'],
      'integrations.sync': ['integration'],
      'integrations.acceptDeletions': ['integration'],
      'integrations.listRuns': ['cursor', 'integration', 'pageSize'],
      'integrations.disconnect': ['integration'],
    });
  });

  it('has no body in a read or a deletion', async () => {
    for (const { method, operation } of operationsOf(await generate())) {
      if (method === 'get' || method === 'delete') {
        expect(operation.requestBody, operation.operationId).toBeUndefined();
      }
    }
  });
});

describe('contract:check of the integrations (task 7.7)', () => {
  it('passes with the committed document', async () => {
    expect(basename(OPENAPI_DOCUMENT_PATH)).toBe('integrations.openapi.json');
    expect(await checkContract()).toEqual({ ok: true, reasons: [] });
  });

  it('fails when the risk of an operation is not the committed one', async () => {
    const document = await generate();
    const path = document.paths['/v1/integrations/{integration}'];
    const changed = {
      ...document,
      paths: {
        ...document.paths,
        '/v1/integrations/{integration}': {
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
