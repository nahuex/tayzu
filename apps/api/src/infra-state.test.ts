/**
 * `046` task 4.2 (design D2, Context "State encryption (Q30)" and "Plan files (Q46)";
 * Resolved decisions Q30, Q41 and Q46): the backend and state encryption. Scenario "The
 * state is encrypted and reached through Entra ID" (`specs/platform-deployment/spec.md`):
 *
 * - **WHEN** the root's backend and encryption configuration are read
 * - **THEN** the backend uses Entra ID authentication with no access key, and state and
 *   plan encryption are enforced
 *
 * Its requirement, "Each environment is declared as code from one root": "The remote state
 * MUST be reached through Entra ID only and MUST be encrypted by OpenTofu's state
 * encryption."
 *
 * Checkov does not inspect `terraform { backend ... }` or `terraform { encryption ... }`,
 * so this file applies text rules over `infra/backend.tf` and `infra/encryption.tf`. HCL is
 * read by the small reader below, not a library (no HCL parser is a dependency): comments
 * (`#`, `//`, `/* ... *\/`) are stripped first, outside string literals and heredocs, so a
 * comment such as "no access key" never trips or satisfies a rule; the text is then read
 * into nested blocks and attributes, and anything the reader does not understand throws,
 * so a misread file fails loudly instead of passing vacuously.
 *
 * ## Contract
 *
 * - The root (`infra/*.tf`, not the modules) declares exactly one `backend` block, inside
 *   `terraform`, in `backend.tf`, and exactly one `encryption` block, inside `terraform`,
 *   in `encryption.tf`, so the files read here are the ones in effect.
 * - The backend is `azurerm` with `use_azuread_auth = true`, exactly once. D2: "`azurerm`
 *   with `use_azuread_auth = true`".
 * - No key-based credential anywhere in the backend block: no `access_key`, `sas_token`,
 *   `client_secret`, `client_certificate*`, or any attribute whose name names an access
 *   key, a SAS, a secret, a password, a certificate, a shared key or a token. Spec: "with
 *   no access key"; D2 (storage controls): "shared-key access disabled, Entra-only".
 * - No `storage_account_name`, `container_name` or `key` in the backend block. D2: "partial
 *   configuration supplied by the workflow, with **one state container and one
 *   state-encryption key per environment** (Q41)". A value committed in the shared root
 *   would be one container for every environment.
 * - `encryption`: `state` and `plan` each appear exactly once, with `enforced = true`
 *   exactly once and a `method` that references a declared method. D2: "an `encryption`
 *   block enforcing encryption for state and plan files"; Q46 (Context): "a `tofu plan
 *   -out` file is encrypted only if the `encryption` block has a `plan { ... enforced =
 *   true }` block next to `state { ... enforced = true }`".
 * - No `unencrypted` method, no reference to one, and no `fallback` block at any depth.
 *   D2: "with no fallback to plaintext".
 * - Every key provider is `azure_vault`, and each method the `state` and `plan` blocks use
 *   takes its `keys` from a declared key provider. Q30 (Context): "OpenTofu 1.13.9 has a
 *   native `azure_vault` key provider ... so D2 uses it".
 * - The key provider takes `vault_uri` and `vault_key_name` from plain `var.<name>`
 *   references, never literals, and those variables are declared in the root with no
 *   `default`. Q41: "one state container and state-encryption key per environment"; a
 *   literal key name, or a default, in the one root shared by both environments would be
 *   one key for both. D2: the key is "always in the bootstrap key vault" (Q30), "Never a
 *   GitHub secret".
 *
 * ## Assumption: who supplies the container and the key
 *
 * D2 says the partial configuration is "supplied by the workflow". The deployment
 * workflow (`.github/workflows/deploy.yml`, D9) does not exist yet, and none of tasks 9.1
 * to 9.5 names `-backend-config`; today's only `tofu init` (`scripts/ci/infra-check.sh`)
 * runs with `-backend=false`. So this file asserts the HCL half only (nothing in the root
 * fixes the container, the key or the storage account, and the key name is a variable),
 * and does not read any workflow. That each environment's job passes its own container and
 * key with `-backend-config`, and its own `TF_VAR_state_encryption_key_name`, belongs to
 * the workflow tests of task 9.
 */
import { readdirSync, readFileSync } from 'node:fs';
import { join } from 'node:path';
import { fileURLToPath } from 'node:url';

import { describe, expect, it } from 'vitest';

const repoRoot = fileURLToPath(new URL('../../../', import.meta.url));
const INFRA_DIR = join(repoRoot, 'infra');
const BACKEND_FILE = 'backend.tf';
const ENCRYPTION_FILE = 'encryption.tf';

/** Named key-based settings of the `azurerm` backend (D2: Entra-only, no shared key). */
const KEY_BASED_SETTINGS: readonly string[] = [
  'access_key',
  'sas_token',
  'client_secret',
  'client_secret_file_path',
  'client_certificate',
  'client_certificate_path',
  'client_certificate_password',
];
/** Any other attribute whose name names a stored credential. */
const CREDENTIAL_NAME = /access_key|sas|secret|password|certificate|shared_key|token/i;
/** D2: the workflow supplies these, per environment; the root never fixes them. */
const LOCATION_SETTINGS: readonly string[] = ['storage_account_name', 'container_name', 'key'];
/** Q30: the native Azure Key Vault key provider of OpenTofu 1.13.9. */
const KEY_PROVIDER_TYPE = 'azure_vault';
const VARIABLE_REFERENCE = /^var\.([A-Za-z_][A-Za-z0-9_-]*)$/;
const METHOD_REFERENCE = /^method\.([A-Za-z_][A-Za-z0-9_-]*)\.([A-Za-z_][A-Za-z0-9_-]*)$/;
const KEY_PROVIDER_REFERENCE =
  /^key_provider\.([A-Za-z_][A-Za-z0-9_-]*)\.([A-Za-z_][A-Za-z0-9_-]*)$/;

// ---------------------------------------------------------------------------------------
// A small HCL reader: comments stripped, then blocks and attributes.
// ---------------------------------------------------------------------------------------

interface HclAttribute {
  readonly name: string;
  /** The expression's source text, trimmed. */
  readonly expression: string;
}

interface HclBody {
  readonly attributes: readonly HclAttribute[];
  readonly blocks: readonly HclBlock[];
}

interface HclBlock {
  readonly type: string;
  readonly labels: readonly string[];
  readonly body: HclBody;
}

const IDENTIFIER = /[A-Za-z_][A-Za-z0-9_-]*/y;
const HEREDOC_START = /<<(-?)([A-Za-z_][A-Za-z0-9_-]*)[ \t]*\r?\n/y;

function lineOf(text: string, position: number): number {
  return text.slice(0, position).split('\n').length;
}

function readError(text: string, position: number, message: string): Error {
  return new Error(`HCL reader: ${message} at line ${String(lineOf(text, position))}`);
}

/** The index just past a template interpolation `${ ... }` or directive `%{ ... }`. */
function skipTemplate(text: string, start: number): number {
  let depth = 0;
  let i = start + 1; // at the `{`
  while (i < text.length) {
    const ch = text.charAt(i);
    if (ch === '"') {
      i = skipString(text, i);
      continue;
    }
    if (ch === '{') depth += 1;
    if (ch === '}') {
      depth -= 1;
      if (depth === 0) return i + 1;
    }
    i += 1;
  }
  throw readError(text, start, 'unterminated template interpolation');
}

/** The index just past the quoted string that starts at `start`. */
function skipString(text: string, start: number): number {
  let i = start + 1;
  while (i < text.length) {
    const ch = text.charAt(i);
    if (ch === '\\') {
      i += 2;
      continue;
    }
    if ((ch === '$' || ch === '%') && text.charAt(i + 1) === '{') {
      i = skipTemplate(text, i);
      continue;
    }
    if (ch === '"') return i + 1;
    if (ch === '\n') break;
    i += 1;
  }
  throw readError(text, start, 'unterminated string');
}

/** The index just past the heredoc that starts at `start`, or `undefined` if none does. */
function skipHeredoc(text: string, start: number): number | undefined {
  HEREDOC_START.lastIndex = start;
  const match = HEREDOC_START.exec(text);
  if (match === null) return undefined;
  const marker = match[2] ?? '';
  let lineStart = start + match[0].length;
  while (lineStart < text.length) {
    const newline = text.indexOf('\n', lineStart);
    const lineEnd = newline === -1 ? text.length : newline;
    if (text.slice(lineStart, lineEnd).trim() === marker) return lineEnd;
    lineStart = lineEnd + 1;
  }
  throw readError(text, start, `unterminated heredoc ${marker}`);
}

/**
 * The text with every comment replaced by spaces (newlines kept, so line numbers hold).
 * String literals and heredocs are copied as they are, so a `#` inside a value stays.
 */
export function stripHclComments(text: string): string {
  let out = '';
  let i = 0;
  while (i < text.length) {
    const ch = text.charAt(i);
    const next = text.charAt(i + 1);
    if (ch === '"') {
      const end = skipString(text, i);
      out += text.slice(i, end);
      i = end;
      continue;
    }
    if (ch === '<' && next === '<') {
      const end = skipHeredoc(text, i);
      if (end !== undefined) {
        out += text.slice(i, end);
        i = end;
        continue;
      }
    }
    if (ch === '#' || (ch === '/' && next === '/')) {
      while (i < text.length && text.charAt(i) !== '\n') {
        out += ' ';
        i += 1;
      }
      continue;
    }
    if (ch === '/' && next === '*') {
      const end = text.indexOf('*/', i + 2);
      if (end === -1) throw readError(text, i, 'unterminated block comment');
      out += text.slice(i, end + 2).replace(/[^\n]/g, ' ');
      i = end + 2;
      continue;
    }
    out += ch;
    i += 1;
  }
  return out;
}

function skipBlank(text: string, start: number, newlines: boolean): number {
  let i = start;
  while (i < text.length) {
    const ch = text.charAt(i);
    if (ch === ' ' || ch === '\t' || ch === '\r' || (newlines && ch === '\n')) i += 1;
    else break;
  }
  return i;
}

function readIdentifier(text: string, start: number): string | undefined {
  IDENTIFIER.lastIndex = start;
  const match = IDENTIFIER.exec(text);
  return match === null ? undefined : match[0];
}

/** An attribute's expression, up to the end of its line at bracket depth 0. */
function readExpression(text: string, start: number): { expression: string; end: number } {
  let depth = 0;
  let i = start;
  while (i < text.length) {
    const ch = text.charAt(i);
    if (ch === '"') {
      i = skipString(text, i);
      continue;
    }
    if (ch === '<' && text.charAt(i + 1) === '<') {
      const end = skipHeredoc(text, i);
      if (end !== undefined) {
        i = end;
        continue;
      }
    }
    if (ch === '(' || ch === '[' || ch === '{') depth += 1;
    if (ch === ')' || ch === ']' || ch === '}') {
      if (depth === 0 && ch === '}') break; // the enclosing one-line block closes
      depth -= 1;
      if (depth < 0) throw readError(text, i, `unbalanced ${ch}`);
    }
    if (ch === '\n' && depth === 0) break;
    i += 1;
  }
  if (depth !== 0) throw readError(text, start, 'unbalanced expression');
  const expression = text.slice(start, i).trim();
  if (expression === '') throw readError(text, start, 'empty expression');
  return { expression, end: i };
}

function readBody(text: string, start: number, nested: boolean): { body: HclBody; end: number } {
  const attributes: HclAttribute[] = [];
  const blocks: HclBlock[] = [];
  let i = start;
  for (;;) {
    i = skipBlank(text, i, true);
    if (i >= text.length) {
      if (nested) throw readError(text, start, 'unterminated block');
      return { body: { attributes, blocks }, end: i };
    }
    if (text.charAt(i) === '}') {
      if (!nested) throw readError(text, i, 'unexpected }');
      return { body: { attributes, blocks }, end: i + 1 };
    }
    const name = readIdentifier(text, i);
    if (name === undefined)
      throw readError(text, i, `unexpected ${JSON.stringify(text.charAt(i))}`);
    i = skipBlank(text, i + name.length, false);
    if (text.charAt(i) === '=' && text.charAt(i + 1) !== '=') {
      const { expression, end } = readExpression(text, i + 1);
      attributes.push({ name, expression });
      i = end;
      continue;
    }
    const labels: string[] = [];
    for (;;) {
      i = skipBlank(text, i, false);
      const ch = text.charAt(i);
      if (ch === '{') break;
      if (ch === '"') {
        const end = skipString(text, i);
        labels.push(text.slice(i + 1, end - 1));
        i = end;
        continue;
      }
      const label = readIdentifier(text, i);
      if (label === undefined) {
        throw readError(text, i, `expected a block label or { after ${name}`);
      }
      labels.push(label);
      i += label.length;
    }
    const inner = readBody(text, i + 1, true);
    blocks.push({ type: name, labels, body: inner.body });
    i = inner.end;
  }
}

/** The file's top-level body, comments stripped. */
export function parseHcl(text: string): HclBody {
  return readBody(stripHclComments(text), 0, false).body;
}

function blocksOf(body: HclBody, type: string): HclBlock[] {
  return body.blocks.filter((block) => block.type === type);
}

function attributesOf(body: HclBody, name: string): HclAttribute[] {
  return body.attributes.filter((attribute) => attribute.name === name);
}

/** Every block at any depth under `body`, with its path (`state > fallback`). */
function allBlocks(body: HclBody, path = ''): { block: HclBlock; path: string }[] {
  return body.blocks.flatMap((block) => {
    const here = [path, [block.type, ...block.labels.map((label) => `"${label}"`)].join(' ')]
      .filter((part) => part !== '')
      .join(' > ');
    return [{ block, path: here }, ...allBlocks(block.body, here)];
  });
}

/** Every attribute at any depth under `body`, with the path of its block. */
function allAttributes(body: HclBody, path = ''): { attribute: HclAttribute; path: string }[] {
  return [
    ...body.attributes.map((attribute) => ({ attribute, path })),
    ...allBlocks(body, path).flatMap(({ block, path: blockPath }) =>
      block.body.attributes.map((attribute) => ({ attribute, path: blockPath })),
    ),
  ];
}

/** The nested blocks `terraform { <type> ... }` of a file. */
function terraformBlocksOf(body: HclBody, type: string): HclBlock[] {
  return blocksOf(body, 'terraform').flatMap((terraform) => blocksOf(terraform.body, type));
}

/** The one `terraform { <type> }` block of the file, or a finding. */
function onlyTerraformBlock(body: HclBody, type: string, findings: string[]): HclBlock | undefined {
  const found = terraformBlocksOf(body, type);
  if (found.length !== 1) {
    findings.push(
      `expected exactly one terraform { ${type} } block, found ${String(found.length)}`,
    );
    return undefined;
  }
  return found[0];
}

// ---------------------------------------------------------------------------------------
// The rules. Each takes a file's text and returns its findings; none means it holds.
// ---------------------------------------------------------------------------------------

/** D2: `azurerm` with `use_azuread_auth = true`. */
export function backendEntraFindings(backendText: string): string[] {
  const findings: string[] = [];
  const backend = onlyTerraformBlock(parseHcl(backendText), 'backend', findings);
  if (backend === undefined) return findings;
  if (backend.labels.length !== 1 || backend.labels[0] !== 'azurerm') {
    findings.push(`backend is ${JSON.stringify(backend.labels)}, not "azurerm"`);
  }
  const auth = attributesOf(backend.body, 'use_azuread_auth');
  if (auth.length !== 1) {
    findings.push(`use_azuread_auth set ${String(auth.length)} times, expected once`);
  }
  for (const { expression } of auth) {
    if (expression !== 'true') findings.push(`use_azuread_auth = ${expression}, not true`);
  }
  return findings;
}

/** Spec "with no access key"; D2 "shared-key access disabled, Entra-only". */
export function backendCredentialFindings(backendText: string): string[] {
  const findings: string[] = [];
  const backend = onlyTerraformBlock(parseHcl(backendText), 'backend', findings);
  if (backend === undefined) return findings;
  for (const { attribute, path } of allAttributes(backend.body)) {
    if (KEY_BASED_SETTINGS.includes(attribute.name) || CREDENTIAL_NAME.test(attribute.name)) {
      findings.push(`backend ${path === '' ? '' : `${path} `}sets key-based ${attribute.name}`);
    }
  }
  return findings;
}

/** D2 and Q41: a partial configuration; the container and key are per environment. */
export function backendLocationFindings(backendText: string): string[] {
  const findings: string[] = [];
  const backend = onlyTerraformBlock(parseHcl(backendText), 'backend', findings);
  if (backend === undefined) return findings;
  for (const { attribute } of allAttributes(backend.body)) {
    if (LOCATION_SETTINGS.includes(attribute.name)) {
      findings.push(
        `backend hard-codes ${attribute.name}; the workflow supplies it per environment`,
      );
    }
  }
  return findings;
}

function declaredMethods(encryption: HclBlock): Map<string, HclBlock> {
  const methods = new Map<string, HclBlock>();
  for (const method of blocksOf(encryption.body, 'method')) {
    methods.set(method.labels.join('.'), method);
  }
  return methods;
}

/** D2 and Q46: `state` and `plan` both enforced, each with a declared method. */
export function encryptionEnforcedFindings(encryptionText: string): string[] {
  const findings: string[] = [];
  const encryption = onlyTerraformBlock(parseHcl(encryptionText), 'encryption', findings);
  if (encryption === undefined) return findings;
  const methods = declaredMethods(encryption);
  for (const target of ['state', 'plan']) {
    const blocks = blocksOf(encryption.body, target);
    if (blocks.length !== 1) {
      findings.push(`expected exactly one ${target} block, found ${String(blocks.length)}`);
      continue;
    }
    const body = (blocks[0] as HclBlock).body;
    const enforced = attributesOf(body, 'enforced');
    if (enforced.length !== 1) {
      findings.push(`${target}: enforced set ${String(enforced.length)} times, expected once`);
    }
    for (const { expression } of enforced) {
      if (expression !== 'true') findings.push(`${target}: enforced = ${expression}, not true`);
    }
    const method = attributesOf(body, 'method');
    if (method.length !== 1) {
      findings.push(`${target}: method set ${String(method.length)} times, expected once`);
    }
    for (const { expression } of method) {
      const reference = METHOD_REFERENCE.exec(expression);
      if (reference === null) {
        findings.push(`${target}: method = ${expression} is not a method reference`);
      } else if (!methods.has(`${reference[1] ?? ''}.${reference[2] ?? ''}`)) {
        findings.push(`${target}: method ${expression} is not declared`);
      }
    }
  }
  return findings;
}

/** D2: "with no fallback to plaintext". */
export function encryptionFallbackFindings(encryptionText: string): string[] {
  const findings: string[] = [];
  const encryption = onlyTerraformBlock(parseHcl(encryptionText), 'encryption', findings);
  if (encryption === undefined) return findings;
  for (const { block, path } of allBlocks(encryption.body)) {
    if (block.type === 'fallback') findings.push(`fallback block at ${path}`);
    if (block.type === 'method' && block.labels[0] === 'unencrypted') {
      findings.push(`unencrypted method at ${path}`);
    }
  }
  for (const { attribute, path } of allAttributes(encryption.body)) {
    if (/\bmethod\.unencrypted\b/.test(attribute.expression)) {
      findings.push(
        `${path === '' ? 'encryption' : path}: ${attribute.name} references an unencrypted method`,
      );
    }
  }
  return findings;
}

/**
 * Q30: the native `azure_vault` key provider, keyed by the methods `state` and `plan`
 * use; Q41: its vault and key name are plain variables, never literals. Returns the
 * findings and the variable names the provider reads.
 */
export function encryptionKeyProviderFindings(encryptionText: string): {
  findings: string[];
  variables: string[];
} {
  const findings: string[] = [];
  const variables: string[] = [];
  const encryption = onlyTerraformBlock(parseHcl(encryptionText), 'encryption', findings);
  if (encryption === undefined) return { findings, variables };
  const providers = new Map<string, HclBlock>();
  for (const provider of blocksOf(encryption.body, 'key_provider')) {
    const name = provider.labels.join('.');
    providers.set(name, provider);
    if (provider.labels[0] !== KEY_PROVIDER_TYPE) {
      findings.push(`key_provider ${name} is not ${KEY_PROVIDER_TYPE}`);
      continue;
    }
    for (const argument of ['vault_uri', 'vault_key_name']) {
      const values = attributesOf(provider.body, argument);
      if (values.length !== 1) {
        findings.push(
          `key_provider ${name}: ${argument} set ${String(values.length)} times, expected once`,
        );
      }
      for (const { expression } of values) {
        const reference = VARIABLE_REFERENCE.exec(expression);
        if (reference === null) {
          findings.push(`key_provider ${name}: ${argument} is not a plain variable reference`);
        } else {
          variables.push(reference[1] ?? '');
        }
      }
    }
  }
  if (providers.size === 0) findings.push('no key_provider declared');
  const methods = declaredMethods(encryption);
  for (const target of ['state', 'plan']) {
    for (const block of blocksOf(encryption.body, target)) {
      for (const { expression } of attributesOf(block.body, 'method')) {
        const reference = METHOD_REFERENCE.exec(expression);
        if (reference === null) continue; // reported by encryptionEnforcedFindings
        const method = methods.get(`${reference[1] ?? ''}.${reference[2] ?? ''}`);
        if (method === undefined) continue; // reported by encryptionEnforcedFindings
        const keys = attributesOf(method.body, 'keys');
        if (keys.length !== 1) {
          findings.push(
            `${target}: method ${expression} sets keys ${String(keys.length)} times, expected once`,
          );
        }
        for (const key of keys) {
          const provider = KEY_PROVIDER_REFERENCE.exec(key.expression);
          if (provider === null) {
            findings.push(`${target}: method ${expression} keys are not a key_provider reference`);
          } else if (!providers.has(`${provider[1] ?? ''}.${provider[2] ?? ''}`)) {
            findings.push(`${target}: method ${expression} keys ${key.expression} is not declared`);
          }
        }
      }
    }
  }
  return { findings, variables: [...new Set(variables)].sort() };
}

/** The root's `variable` blocks (`infra/*.tf`), by name. */
function rootVariables(): Map<string, HclBlock[]> {
  const variables = new Map<string, HclBlock[]>();
  for (const file of rootFiles()) {
    for (const variable of blocksOf(parseHcl(readInfra(file)), 'variable')) {
      const name = variable.labels[0] ?? '';
      variables.set(name, [...(variables.get(name) ?? []), variable]);
    }
  }
  return variables;
}

function rootFiles(): string[] {
  return readdirSync(INFRA_DIR)
    .filter((file) => file.endsWith('.tf'))
    .sort();
}

function readInfra(file: string): string {
  return readFileSync(join(INFRA_DIR, file), 'utf8');
}

/** Replace `search` once; throws if absent, so a mutation never silently does nothing. */
function mutate(text: string, search: string | RegExp, replacement: string): string {
  const found = typeof search === 'string' ? text.includes(search) : search.test(text);
  if (!found) throw new Error(`mutation anchor not found: ${String(search)}`);
  return text.replace(search, replacement);
}

// ---------------------------------------------------------------------------------------

describe('046 4.2: The state is encrypted and reached through Entra ID', () => {
  it('the root declares one backend, in backend.tf, and one encryption block, in encryption.tf', () => {
    const where: Record<string, string[]> = { backend: [], encryption: [] };
    for (const file of rootFiles()) {
      const body = parseHcl(readInfra(file));
      for (const type of ['backend', 'encryption']) {
        for (const block of terraformBlocksOf(body, type)) {
          (where[type] as string[]).push(`${file}: ${[type, ...block.labels].join(' ')}`);
        }
      }
    }
    expect(where.backend).toEqual([`${BACKEND_FILE}: backend azurerm`]);
    expect(where.encryption).toEqual([`${ENCRYPTION_FILE}: encryption`]);
  });

  it('the backend is azurerm and uses Entra ID authentication (use_azuread_auth = true)', () => {
    expect(backendEntraFindings(readInfra(BACKEND_FILE))).toEqual([]);
  });

  it('the backend has no access key, SAS token, client secret or other key-based setting', () => {
    expect(backendCredentialFindings(readInfra(BACKEND_FILE))).toEqual([]);
  });

  it('the backend is a partial configuration: no storage_account_name, container_name or key (per environment, Q41)', () => {
    expect(backendLocationFindings(readInfra(BACKEND_FILE))).toEqual([]);
  });

  it('state and plan encryption are both enforced, each with a declared method (D2, Q46)', () => {
    expect(encryptionEnforcedFindings(readInfra(ENCRYPTION_FILE))).toEqual([]);
  });

  it('the encryption block has no unencrypted method and no fallback (D2)', () => {
    expect(encryptionFallbackFindings(readInfra(ENCRYPTION_FILE))).toEqual([]);
  });

  it('the key provider is azure_vault, keys the state and plan methods, and takes the vault URI and key name from variables (Q30, Q41)', () => {
    const { findings, variables } = encryptionKeyProviderFindings(readInfra(ENCRYPTION_FILE));
    expect(findings).toEqual([]);
    expect(variables).toContain('state_encryption_key_name');
  });

  it('the vault URI and key name variables are declared in the root with no default (one key per environment, Q41)', () => {
    const { variables } = encryptionKeyProviderFindings(readInfra(ENCRYPTION_FILE));
    expect(variables.length, 'the key provider reads at least one variable').toBeGreaterThan(0);
    const declared = rootVariables();
    const problems: string[] = [];
    for (const name of variables) {
      const blocks = declared.get(name) ?? [];
      if (blocks.length !== 1) {
        problems.push(`${name}: declared ${String(blocks.length)} times`);
        continue;
      }
      if (attributesOf((blocks[0] as HclBlock).body, 'default').length > 0) {
        problems.push(`${name}: has a default`);
      }
    }
    expect(problems).toEqual([]);
  });
});

describe('046 4.2: the state rules are not vacuous', () => {
  const backend = (): string => readInfra(BACKEND_FILE);
  const encryption = (): string => readInfra(ENCRYPTION_FILE);
  const BACKEND_OPEN = /backend\s+"azurerm"\s*\{/;

  it('comments neither trip nor satisfy a rule', () => {
    const commented = mutate(
      backend(),
      BACKEND_OPEN,
      'backend "azurerm" {\n    # access_key = "x"\n    // sas_token = "y"\n    /* client_secret = "z"\n    container_name = "c" */',
    );
    expect(backendCredentialFindings(commented)).toEqual([]);
    expect(backendLocationFindings(commented)).toEqual([]);
    const commentedAuth = mutate(
      backend(),
      /use_azuread_auth\s*=\s*true/,
      '# use_azuread_auth = true',
    );
    expect(backendEntraFindings(commentedAuth)).not.toEqual([]);
    const commentedFallback = mutate(
      encryption(),
      /state\s*\{/,
      'state {\n      # fallback { method = method.unencrypted.none }',
    );
    expect(encryptionFallbackFindings(commentedFallback)).toEqual([]);
  });

  it('a # inside a string is not a comment', () => {
    expect(parseHcl('a = "x # y"\n').attributes).toEqual([{ name: 'a', expression: '"x # y"' }]);
  });

  it('flags an access key, a SAS token or a client secret in the backend', () => {
    for (const setting of ['access_key = "k"', 'sas_token = "t"', 'client_secret = var.s']) {
      const mutated = mutate(backend(), BACKEND_OPEN, `backend "azurerm" {\n    ${setting}`);
      expect(backendCredentialFindings(mutated), setting).not.toEqual([]);
    }
  });

  it('flags use_azuread_auth removed or false', () => {
    expect(
      backendEntraFindings(mutate(backend(), /^\s*use_azuread_auth\s*=\s*true\s*$/m, '')),
    ).not.toEqual([]);
    expect(
      backendEntraFindings(
        mutate(backend(), /use_azuread_auth\s*=\s*true/, 'use_azuread_auth = false'),
      ),
    ).not.toEqual([]);
  });

  it('flags a hard-coded storage account, container or key', () => {
    for (const setting of ['storage_account_name = "s"', 'container_name = "c"', 'key = "k"']) {
      const mutated = mutate(backend(), BACKEND_OPEN, `backend "azurerm" {\n    ${setting}`);
      expect(backendLocationFindings(mutated), setting).not.toEqual([]);
    }
  });

  it('flags enforced = false on state or on plan, and a missing plan block', () => {
    const state = mutate(encryption(), /(state\s*\{[^}]*?enforced\s*=\s*)true/, '$1false');
    expect(encryptionEnforcedFindings(state)).not.toEqual([]);
    const plan = mutate(encryption(), /(plan\s*\{[^}]*?enforced\s*=\s*)true/, '$1false');
    expect(encryptionEnforcedFindings(plan)).not.toEqual([]);
    const noPlan = mutate(encryption(), /plan\s*\{[^}]*\}/, '');
    expect(encryptionEnforcedFindings(noPlan)).not.toEqual([]);
  });

  it('flags a fallback block and an unencrypted method', () => {
    const fallback = mutate(
      encryption(),
      /state\s*\{/,
      'state {\n      fallback {\n        method = method.aes_gcm.state\n      }',
    );
    expect(encryptionFallbackFindings(fallback)).not.toEqual([]);
    const unencrypted = mutate(
      encryption(),
      /(plan\s*\{[^}]*?method\s*=\s*)method\.[A-Za-z_][\w-]*\.[A-Za-z_][\w-]*/,
      '$1method.unencrypted.none',
    ).replace(/(encryption\s*\{)/, '$1\n    method "unencrypted" "none" {}');
    expect(encryptionFallbackFindings(unencrypted)).not.toEqual([]);
  });

  it('flags a literal key name or vault URI, and a non-azure_vault key provider', () => {
    const keyName = mutate(encryption(), /var\.state_encryption_key_name/, '"tayzu-state-sandbox"');
    expect(encryptionKeyProviderFindings(keyName).findings).not.toEqual([]);
    const vault = mutate(
      encryption(),
      /var\.state_encryption_vault_uri/,
      '"https://kv.vault.azure.net/"',
    );
    expect(encryptionKeyProviderFindings(vault).findings).not.toEqual([]);
    const pbkdf2 = mutate(
      encryption(),
      /(encryption\s*\{)/,
      '$1\n    key_provider "pbkdf2" "p" {\n      passphrase = "correct horse battery staple"\n    }',
    );
    expect(encryptionKeyProviderFindings(pbkdf2).findings).not.toEqual([]);
  });

  it('throws on text it cannot read instead of passing', () => {
    expect(() => parseHcl('terraform {\n  backend "azurerm" {\n')).toThrow(/HCL reader/);
    expect(() => parseHcl('a = "unterminated\n')).toThrow(/HCL reader/);
  });
});
