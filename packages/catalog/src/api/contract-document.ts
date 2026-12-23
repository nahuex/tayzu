/**
 * What every contract of the API needs to be a committed document of `openapi/`: its generation, and
 * the drift check of `pnpm contract:check` (001 design D11). `@tayzu/integrations` uses it too,
 * through `@tayzu/catalog/contract-document` (004 design D9). It is for scripts and tests only.
 */
import { mkdir, readFile, writeFile } from 'node:fs/promises';
import { dirname } from 'node:path';
import { fileURLToPath } from 'node:url';

import type { AnyContractRouter, OpenAPI } from '@orpc/contract';
import { OpenAPIGenerator } from '@orpc/openapi';
import { ZodToJsonSchemaConverter } from '@orpc/zod/zod4';

export interface ContractDocumentOptions {
  readonly contract: AnyContractRouter;
  readonly title: string;
  /** The file is `openapi/<name>.openapi.json`. */
  readonly name: string;
  /** The check compares only the content, not the bytes (001 design D11 asks for the bytes). */
  readonly ignoreFormatting?: boolean;
}

export interface ContractCheckOptions {
  readonly router?: AnyContractRouter;
  readonly committedDocumentPath?: string;
}

export interface ContractCheckResult {
  readonly ok: boolean;
  readonly reasons: readonly string[];
}

export interface ContractDocument {
  /** The committed file. */
  readonly path: string;
  readonly generate: (router?: AnyContractRouter) => Promise<OpenAPI.Document>;
  /** Writes the committed file. */
  readonly write: () => Promise<void>;
  readonly check: (options?: ContractCheckOptions) => Promise<ContractCheckResult>;
}

const openApiGenerator = new OpenAPIGenerator({
  schemaConverters: [new ZodToJsonSchemaConverter()],
});

function isPlainObject(value: unknown): value is Record<string, unknown> {
  return typeof value === 'object' && value !== null && !Array.isArray(value);
}

/**
 * Serializes `document` with object keys sorted at every depth (arrays keep
 * their own order; design D11's "stable key order"), so two generations of
 * the same contract byte-diff identically regardless of property insertion
 * order.
 */
export function serializeWithStableKeyOrder(document: unknown): string {
  return `${JSON.stringify(sortKeysDeep(document), null, 2)}\n`;
}

function sortKeysDeep(value: unknown): unknown {
  if (Array.isArray(value)) return value.map(sortKeysDeep);
  if (isPlainObject(value)) {
    const sorted: Record<string, unknown> = {};
    for (const key of Object.keys(value).sort()) {
      sorted[key] = sortKeysDeep(value[key]);
    }
    return sorted;
  }
  return value;
}

const FORBIDDEN_CONTEXT_FIELDS = ['tenantId', 'actor'] as const;

/** Recursively collects every JSON Schema property name reachable from `schema` (objects, arrays, and union branches). */
function collectSchemaPropertyNames(schema: unknown, names: Set<string>): void {
  if (!isPlainObject(schema)) return;

  const properties = schema['properties'];
  if (isPlainObject(properties)) {
    for (const [key, value] of Object.entries(properties)) {
      names.add(key);
      collectSchemaPropertyNames(value, names);
    }
  }

  if ('items' in schema) collectSchemaPropertyNames(schema['items'], names);

  for (const combinator of ['anyOf', 'oneOf', 'allOf'] as const) {
    const branches = schema[combinator];
    if (Array.isArray(branches)) {
      for (const branch of branches) collectSchemaPropertyNames(branch, names);
    }
  }
}

/**
 * Spec "Contract cannot carry the tenant"; design D3: scans every operation's
 * request schema (path/query parameters and JSON body) for a property
 * literally named `tenantId` or `actor`, at any depth.
 */
function findForbiddenContextFields(document: OpenAPI.Document): string[] {
  const reasons: string[] = [];
  const paths = document.paths ?? {};

  for (const [path, methods] of Object.entries(paths)) {
    if (!isPlainObject(methods)) continue;

    for (const [method, operation] of Object.entries(methods)) {
      if (!isPlainObject(operation)) continue;

      const names = new Set<string>();
      const parameters = operation['parameters'];
      if (Array.isArray(parameters)) {
        for (const parameter of parameters) {
          if (isPlainObject(parameter) && typeof parameter['name'] === 'string') {
            names.add(parameter['name']);
          }
        }
      }

      const requestBody = operation['requestBody'];
      if (isPlainObject(requestBody)) {
        const content = requestBody['content'];
        if (isPlainObject(content)) {
          for (const mediaType of Object.values(content)) {
            if (isPlainObject(mediaType)) collectSchemaPropertyNames(mediaType['schema'], names);
          }
        }
      }

      for (const forbidden of FORBIDDEN_CONTEXT_FIELDS) {
        if (names.has(forbidden)) {
          reasons.push(
            `${method.toUpperCase()} ${path}: request carries "${forbidden}", which must be host-supplied only (design D3)`,
          );
        }
      }
    }
  }

  return reasons;
}

export function defineContractDocument({
  contract,
  title,
  name,
  ignoreFormatting = false,
}: ContractDocumentOptions): ContractDocument {
  const path = fileURLToPath(new URL(`../../../../openapi/${name}.openapi.json`, import.meta.url));
  const generate = (router: AnyContractRouter = contract): Promise<OpenAPI.Document> =>
    openApiGenerator.generate(router, { info: { title, version: '0.0.0' } });

  return {
    path,
    generate,

    async write() {
      const document = await generate();
      await mkdir(dirname(path), { recursive: true });
      await writeFile(path, serializeWithStableKeyOrder(document), 'utf8');
    },

    /**
     * Regenerates the document and compares its stable-key-order serialization with the committed
     * file. Independently, it scans for a forbidden `tenantId` or `actor` field. `ok` is `false`
     * if either check finds anything.
     */
    async check({ router, committedDocumentPath = path } = {}) {
      const reasons: string[] = [];
      const current = await generate(router);
      try {
        const text = await readFile(committedDocumentPath, 'utf8');
        const committed = ignoreFormatting ? serializeWithStableKeyOrder(JSON.parse(text)) : text;
        if (committed !== serializeWithStableKeyOrder(current)) {
          reasons.push(
            `The generated OpenAPI document drifted from the committed document at ${committedDocumentPath}.`,
          );
        }
      } catch {
        reasons.push(`Could not read the committed OpenAPI document at ${committedDocumentPath}.`);
      }
      reasons.push(...findForbiddenContextFields(current));
      return { ok: reasons.length === 0, reasons };
    },
  };
}

/** The body of a `contract:check` script: a problem ends the process with an error. */
export async function reportContractCheck({ check }: ContractDocument): Promise<void> {
  const { ok, reasons } = await check();
  for (const reason of reasons) console.error(reason);
  if (!ok) process.exitCode = 1;
}
