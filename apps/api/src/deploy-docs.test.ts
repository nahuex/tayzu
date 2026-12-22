/**
 * Unit test for `049` task 3.4 (design D2, D3, D5 and D7): the security documents
 * describe the deployment workflow as it is. `docs/security/secrets.md` names every
 * variable and secret `.github/workflows/deploy.yml` reads and the scopes of a
 * dispatch, `attack-surfaces.md` records what the public workflow logs show, and
 * `dependencies.md` states the sandbox exception to its mount rule.
 *
 * This file lives in `apps/api/src` like `release-checklist.test.ts`. Names, scopes and
 * gate ids are read from the workflow and the release documents, not listed here.
 */
import { describe, expect, it } from 'vitest';

import { allRows, gateIdsIn, proseBlocks, readDoc } from './__fixtures__/release-tables.js';
import {
  child,
  listOf,
  parseYaml,
  stripComment,
  triggerNode,
} from './__fixtures__/workflow-yaml.js';

const WORKFLOW = readDoc('.github/workflows/deploy.yml');
const SECRETS_DOC = 'docs/security/secrets.md';
const SURFACES_DOC = 'docs/security/attack-surfaces.md';
const DEPENDENCIES_DOC = 'docs/security/dependencies.md';

/** The names a context (`vars` or `secrets`) supplies to the workflow. */
function namesOf(context: 'vars' | 'secrets', workflow: string): string[] {
  const code = workflow.split('\n').map(stripComment).join('\n');
  const names = [...code.matchAll(new RegExp(`\\b${context}\\.([A-Z][A-Z0-9_]*)\\b`, 'g'))];
  return [...new Set(names.map((m) => m[1] ?? ''))].sort();
}

const names = (text: string, name: string): boolean =>
  new RegExp(`(?<![A-Z0-9_])${name}(?![A-Z0-9_])`).test(text);

/** The sentences of a document; a table row is never joined with another one. */
const sentences = (text: string): string[] => [
  ...proseBlocks(text).flatMap((block) => block.split(/\.\s+/)),
  ...text
    .split('\n')
    .filter((line) => line.trim().startsWith('|'))
    .flatMap((line) => line.replace(/\s+/g, ' ').split(/\.\s+/)),
];

/** Names no sentence calls a secret, or that a sentence lists among the `vars.*`. */
function notDescribedAsSecret(text: string, secrets: readonly string[]): string[] {
  return secrets.filter((name) => {
    const own = sentences(text).filter((s) => names(s, name));
    const asVariable = own.some((s) => s.includes('`vars.*`') && !s.includes('`secrets.*`'));
    return asVariable || !own.some((s) => /\bsecrets?\b/i.test(s));
  });
}

/** The `##` and `###` sections of a document. */
const sections = (text: string): string[] => text.split(/\n(?=#{2,3} )/);

describe('security documents of the deployment workflow (049 task 3.4)', () => {
  const variables = namesOf('vars', WORKFLOW);
  const secrets = namesOf('secrets', WORKFLOW);

  it('every variable and secret deploy.yml reads is documented in secrets.md', () => {
    expect(variables).toContain('TAYZU_DEPLOY_ENABLED');
    expect(secrets).toContain('TF_VAR_DATABASE_ADMINISTRATOR_PASSWORD');
    // No form that the name search would miss.
    expect(WORKFLOW).not.toMatch(/\b(?:vars|secrets)\s*\[|toJSON\(\s*(?:vars|secrets)\b/i);
    const text = readDoc(SECRETS_DOC);
    expect([...variables, ...secrets].filter((name) => !names(text, name))).toEqual([]);
  });

  it('secrets.md describes each secret of deploy.yml as a secret, not as a variable', () => {
    expect(notDescribedAsSecret(readDoc(SECRETS_DOC), secrets)).toEqual([]);
  });

  it('secrets.md documents every scope of a dispatch', () => {
    const inputs = child(child(triggerNode(parseYaml(WORKFLOW)), 'workflow_dispatch'), 'inputs');
    const scopes = listOf(child(child(inputs, 'scope'), 'options'));
    expect(scopes).toHaveLength(3);
    const documented = sections(readDoc(SECRETS_DOC)).filter(
      (s) => /\bscopes?\b/i.test(s) && scopes.every((scope) => s.includes(`\`${scope}\``)),
    );
    expect(documented, `a section naming ${scopes.join(', ')}`).not.toEqual([]);
  });

  it('attack-surfaces.md records what the public workflow logs show, as a residual', () => {
    const recorded = sections(readDoc(SURFACES_DOC)).filter((s) =>
      [/\blogs?\b/i, /\bpublic\b/i, /\bresidual\b/i, /resource\s+names?/i, /host\s+name/i].every(
        (p) => p.test(s),
      ),
    );
    expect(recorded).not.toEqual([]);
  });

  it('dependencies.md states which gates follow the sandbox mount, and that production has no exception', () => {
    const stated = sections(readDoc(DEPENDENCIES_DOC)).filter((s) => {
      const prose = proseBlocks(s).join('\n');
      return (
        [
          'G-MOUNT-SANDBOX',
          'G-EMAIL-INVITATION',
          'G-LOAD-I5',
          'G-DAST-ZAP-SANDBOX',
          'G-MOUNT-PRODUCTION',
        ].every((id) => gateIdsIn(prose).includes(id)) && /\bsynthetic\b/i.test(prose)
      );
    });
    expect(stated).not.toEqual([]);
  });

  it('the security documents name only gates of the release documents', () => {
    const known = new Set(allRows().map((r) => r.id));
    const stale = [SECRETS_DOC, SURFACES_DOC, DEPENDENCIES_DOC].flatMap((file) =>
      [...readDoc(file).matchAll(/`(G-[A-Z0-9-]+)`/g)]
        .map((m) => m[1] ?? '')
        .filter((id) => !known.has(id))
        .map((id) => `${file}: ${id}`),
    );
    expect(stale).toEqual([]);
  });
});

describe('the document checks find a wrong description', () => {
  it('reads names from expressions only, not from comments or file names', () => {
    const workflow = 'a: ${{ vars.ONE }} # vars.TWO\nb: x.tfvars.json\nc: ${{ secrets.THREE }}';
    expect(namesOf('vars', workflow)).toEqual(['ONE']);
    expect(namesOf('secrets', workflow)).toEqual(['THREE']);
  });

  it('does not take a longer name for a shorter one', () => {
    expect(names('`TF_VAR_PUBLIC_HOST_NAME`', 'PUBLIC_HOST')).toBe(false);
    expect(names('`PUBLIC_HOST`', 'PUBLIC_HOST')).toBe(true);
  });

  it.each([
    ['listed among the variables', 'Variables (`vars.*`), not secrets: `A_KEY`.', ['A_KEY']],
    ['named without its kind', 'The workflow reads `A_KEY`.', ['A_KEY']],
    ['not named', 'Nothing.', ['A_KEY']],
    ['a secret in prose', 'Variables (`vars.*`): `B`. The secrets are `A_KEY`.', []],
    ['a secret in a table', '| `A_KEY` | Secret of `plan-<env>` |', []],
  ])('a secret %s', (_name, text, expected) => {
    expect(notDescribedAsSecret(text, ['A_KEY'])).toEqual(expected);
  });
});
