/**
 * DAST API scan coverage check (task 13.13, `002` VCDM M18). A ZAP report in
 * which no `/v1/*` operation answered 2xx means the scan only ever met 401 or
 * 415, so it must fail instead of passing silently; the identity scan is
 * checked per operation (046 design D13). Failure messages carry counts and
 * the document's own path templates only, never a URI, header or body.
 */
import { readFileSync } from 'node:fs';
import { basename } from 'node:path';
import { pathToFileURL } from 'node:url';

import { readDastExclusions } from './dast-openapi.js';

export interface DastCoverage {
  /** Responses to `/v1/*` operation requests found in the report. */
  operationResponses: number;
  /** Of those, the ones with a 2xx status. */
  successResponses: number;
}

const STATUS_LINE = /^HTTP\/\d(?:\.\d)?[ \t]+(\d{3})(?:[ \t]|$)/;
const REQUEST_LINE = /^([A-Z]+)[ \t]+(\S+)[ \t]+HTTP\/\d/;

/**
 * The report is `api_messages.json`, written by `zap-api-hook.py` from ZAP's
 * own history (`core.messages`): `{ messages: [{ requestHeader, responseHeader }] }`,
 * each field holding the first line of the raw header (request or status line).
 * The `-J` report has no headers, and a 2xx raises no alert, so no ZAP report
 * template would list it.
 */
function messages(report: unknown): Record<string, unknown>[] {
  if (typeof report !== 'object' || report === null) return [];
  const list = (report as Record<string, unknown>)['messages'];
  if (!Array.isArray(list)) return [];
  return list.filter(
    (item): item is Record<string, unknown> => typeof item === 'object' && item !== null,
  );
}

function operationRequest(
  requestHeader: unknown,
): { readonly method: string; readonly path: string } | undefined {
  if (typeof requestHeader !== 'string') return undefined;
  const line = REQUEST_LINE.exec(requestHeader.split(/\r?\n/, 1)[0] ?? '');
  const method = line?.[1];
  const target = line?.[2];
  if (method === undefined || target === undefined) return undefined;
  try {
    const { pathname } = new URL(target);
    return pathname.startsWith('/v1/') ? { method, path: pathname } : undefined;
  } catch {
    return undefined;
  }
}

/** The status of a raw response header block; only its first line counts. */
function statusOf(responseHeader: unknown): number | undefined {
  if (typeof responseHeader !== 'string') return undefined;
  const firstLine = responseHeader.split(/\r?\n/, 1)[0] ?? '';
  const match = STATUS_LINE.exec(firstLine);
  return match?.[1] === undefined ? undefined : Number(match[1]);
}

export function measureDastCoverage(report: unknown): DastCoverage {
  let operationResponses = 0;
  let successResponses = 0;
  for (const message of messages(report)) {
    if (operationRequest(message['requestHeader']) === undefined) continue;
    const status = statusOf(message['responseHeader']);
    if (status === undefined) continue;
    operationResponses += 1;
    if (status >= 200 && status < 300) successResponses += 1;
  }
  return { operationResponses, successResponses };
}

export function assertDastCoverage(report: unknown): DastCoverage {
  // Fail closed: a report without any header field is a format change (or a
  // hook that did not run), never a scan result.
  if (!messages(report).some((message) => typeof message['responseHeader'] === 'string')) {
    throw new Error('DAST API scan report has no response header fields');
  }
  const coverage = measureDastCoverage(report);
  if (coverage.successResponses === 0) {
    throw new Error(
      `DAST API scan saw no 2xx operation response (${String(coverage.operationResponses)} operation responses, 0 successful)`,
    );
  }
  return coverage;
}

const HTTP_METHODS: ReadonlySet<string> = new Set([
  'GET',
  'PUT',
  'POST',
  'DELETE',
  'OPTIONS',
  'HEAD',
  'PATCH',
  'TRACE',
]);

interface Operation {
  readonly method: string;
  readonly path: string;
}

/** Every `METHOD /template` operation of an OpenAPI document; fails closed on a malformed one. */
function operationsOf(document: unknown): Operation[] {
  const paths =
    typeof document === 'object' && document !== null
      ? (document as Record<string, unknown>)['paths']
      : undefined;
  if (typeof paths !== 'object' || paths === null) {
    throw new Error('DAST API scan document has no paths');
  }
  return Object.entries(paths as Record<string, unknown>).flatMap(([path, item]) =>
    typeof item === 'object' && item !== null
      ? Object.keys(item)
          .map((key) => key.toUpperCase())
          .filter((method) => HTTP_METHODS.has(method))
          .map((method) => ({ method, path }))
      : [],
  );
}

/** Whether a request path fills a path template; a `{name}` segment is one non-empty segment. */
function fillsTemplate(path: string, template: string): boolean {
  const segments = path.split('/');
  const parts = template.split('/');
  return (
    segments.length === parts.length &&
    parts.every((part, at) => {
      const segment = segments[at] ?? '';
      return /^\{[^/{}]+\}$/.test(part) ? segment !== '' : segment === part;
    })
  );
}

/**
 * 046 design D13: every operation of `document` that `exclusions` does not
 * list must have at least one 2xx response in `report`, matched by method and
 * by path template, so a new operation that is neither scanned nor excluded
 * fails the scan. The message names templates only, never a concrete URI.
 */
export function assertOperationCoverage(
  document: unknown,
  exclusions: readonly { readonly method: string; readonly path: string }[],
  report: unknown,
): void {
  const successes = messages(report).flatMap((message) => {
    const request = operationRequest(message['requestHeader']);
    const status = statusOf(message['responseHeader']);
    return request !== undefined && status !== undefined && status >= 200 && status < 300
      ? [request]
      : [];
  });
  const uncovered = operationsOf(document)
    .filter(
      (op) => !exclusions.some((entry) => entry.method === op.method && entry.path === op.path),
    )
    .filter(
      (op) =>
        !successes.some(
          (request) => request.method === op.method && fillsTemplate(request.path, op.path),
        ),
    )
    .map((op) => `${op.method} ${op.path}`);
  if (uncovered.length > 0) {
    throw new Error(
      `DAST API scan saw no 2xx response for ${String(uncovered.length)} operations: ${uncovered.join(', ')}`,
    );
  }
}

/** `--operations <document> <exclusions.json> <messages.json>`: the per-operation check. */
function mainOperations(documentPath: string, exclusionsPath: string, reportPath: string): void {
  try {
    const name = basename(documentPath).replace(/\.openapi\.json$/, '');
    const exclusions = readDastExclusions(exclusionsPath).filter(
      (entry) => entry.document === name,
    );
    const document: unknown = JSON.parse(readFileSync(documentPath, 'utf8'));
    assertOperationCoverage(document, exclusions, JSON.parse(readFileSync(reportPath, 'utf8')));
    console.log(`DAST API scan coverage: every non-excluded ${name} operation answered 2xx.`);
  } catch (error) {
    console.error(
      error instanceof Error && error.message.startsWith('DAST ')
        ? error.message
        : 'DAST API scan report could not be read',
    );
    process.exit(1);
  }
}

export interface ProbeCoverage {
  /** Every response in the probe result. */
  responses: number;
  /** Of those, the 2xx answers of the password-reset request route. */
  requestRouteSuccesses: number;
}

const PROBE_REQUEST_ROUTE = '/v1/auth/password-reset/request';

/** Counts the DAST probe's responses (044 task 14.2); fails closed, with counts only. */
export function assertProbeCoverage(result: unknown): ProbeCoverage {
  const list =
    typeof result === 'object' && result !== null
      ? (result as Record<string, unknown>)['responses']
      : undefined;
  if (!Array.isArray(list) || list.length === 0) {
    throw new Error('DAST probe result has no responses');
  }
  let requestRouteSuccesses = 0;
  for (const item of list as unknown[]) {
    if (typeof item !== 'object' || item === null) continue;
    const { path, status } = item as Record<string, unknown>;
    if (
      path === PROBE_REQUEST_ROUTE &&
      typeof status === 'number' &&
      status >= 200 &&
      status < 300
    ) {
      requestRouteSuccesses += 1;
    }
  }
  if (requestRouteSuccesses === 0) {
    throw new Error(
      `DAST probe saw no 2xx on the request route (${String(list.length)} responses, 0 successful)`,
    );
  }
  return { responses: list.length, requestRouteSuccesses };
}

function mainProbe(path: string): void {
  try {
    const coverage = assertProbeCoverage(JSON.parse(readFileSync(path, 'utf8')));
    console.log(
      `DAST probe coverage: ${String(coverage.responses)} responses, ${String(coverage.requestRouteSuccesses)} 2xx on the request route.`,
    );
  } catch (error) {
    console.error(
      error instanceof Error && error.message.startsWith('DAST probe')
        ? error.message
        : 'DAST probe result could not be read',
    );
    process.exit(1);
  }
}

function main(): void {
  if (process.argv[2] === '--probe' && process.argv[3] !== undefined) {
    mainProbe(process.argv[3]);
    return;
  }
  const [flag, documentPath, exclusionsPath, reportPath] = process.argv.slice(2);
  if (
    flag === '--operations' &&
    documentPath !== undefined &&
    exclusionsPath !== undefined &&
    reportPath !== undefined
  ) {
    mainOperations(documentPath, exclusionsPath, reportPath);
    return;
  }
  const path = process.argv[2];
  if (path === undefined) {
    console.error(
      'usage: dast-coverage.ts <api_messages.json> | --operations <document> <exclusions.json> <messages.json> | --probe <result.json>',
    );
    process.exit(2);
  }
  try {
    const coverage = assertDastCoverage(JSON.parse(readFileSync(path, 'utf8')));
    console.log(
      `DAST API scan coverage: ${String(coverage.successResponses)} of ${String(coverage.operationResponses)} operation responses were 2xx.`,
    );
  } catch (error) {
    console.error(
      error instanceof Error && error.message.startsWith('DAST API scan')
        ? error.message
        : 'DAST API scan report could not be read',
    );
    process.exit(1);
  }
}

const isDirectlyExecuted =
  process.argv[1] !== undefined && import.meta.url === pathToFileURL(process.argv[1]).href;

if (isDirectlyExecuted) {
  main();
}
