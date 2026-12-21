/**
 * `046` Resolved decision Q116 (amends D5, D9 and Q46): the workloads' first images.
 *
 * Q116: "The apps and jobs exist only with `workload_secrets_ready`, their module
 * preconditions require an image, but the root passed none and the images were built only by
 * the release, after the apply. [...] Decision: root variables `application_image`,
 * `cerbos_image` and `otel_collector_image`, nullable and validated as
 * `<registry>/<repository>@sha256:<64 hex>`, passed to the containers module (the application
 * image to the API and every job)." The values reach the plan only from the deployment
 * workflow (`deploy-workflow.test.ts`), so no variables file sets them.
 *
 * This file reads the root module with the shared HCL reader of `__fixtures__/hcl-eval.ts`
 * and needs no Checkov container.
 *
 * ## Contract (red phase: the root declares none of the three and passes no image)
 *
 * - Each of the three is declared once in the root's `.tf` files, with `type = string`,
 *   `default = null` and one `validation` whose condition is
 *   `var.<name> == null || can(regex("<pattern>", var.<name>))` (either operand order), the
 *   pattern being exactly `^[a-z0-9]+\.azurecr\.io/[a-z0-9-]+@sha256:[0-9a-f]{64}$` once the
 *   HCL string is unescaped.
 * - The root's `module "containers"` sets `api_image` and `job_image` to
 *   `var.application_image`, `cerbos_image` to `var.cerbos_image` and `otel_collector_image`
 *   to `var.otel_collector_image`.
 * - No `infra/environments/*.tfvars.json` and no `.tfvars` file of the root sets any of them.
 */
import { readdirSync, readFileSync } from 'node:fs';
import { join, relative } from 'node:path';
import { fileURLToPath } from 'node:url';

import { describe, expect, it } from 'vitest';

import {
  attribute,
  childBlocks,
  loadModule,
  parseHcl,
  type HclBlock,
} from './__fixtures__/hcl-eval.js';

const REPO_ROOT = fileURLToPath(new URL('../../../', import.meta.url));
const INFRA_DIR = join(REPO_ROOT, 'infra');
const ENVIRONMENTS_DIR = join(INFRA_DIR, 'environments');

const ROOT_IMAGE_VARIABLES = ['application_image', 'cerbos_image', 'otel_collector_image'] as const;
/** Q116: `<registry>/<repository>@sha256:<64 hex>`, the pattern each validation accepts. */
const IMAGE_DIGEST_PATTERN = '^[a-z0-9]+\\.azurecr\\.io/[a-z0-9-]+@sha256:[0-9a-f]{64}$';
/** The containers module input each root variable feeds (the application image twice). */
const ROOT_IMAGE_WIRING: readonly (readonly [input: string, variable: string])[] = [
  ['api_image', 'application_image'],
  ['job_image', 'application_image'],
  ['cerbos_image', 'cerbos_image'],
  ['otel_collector_image', 'otel_collector_image'],
];

const ROOT = loadModule(INFRA_DIR);

function rootBlocks(type: string, label: string): HclBlock[] {
  return ROOT.blocks.filter((block) => block.type === type && block.labels[0] === label);
}

/** An attribute's source text with its whitespace removed, or undefined. */
function flatSource(block: HclBlock | undefined, name: string): string | undefined {
  if (block === undefined) return undefined;
  return attribute(block.body, name)?.source.replace(/\s+/g, '');
}

/** An HCL quoted string's content with its escapes resolved (`\\` to `\`, `\"` to `"`). */
function hclUnescape(content: string): string {
  return content.replace(/\\(["\\])/g, '$1');
}

/**
 * The regex pattern of a condition that accepts null or one `can(regex(...))` match, or a
 * description of the condition when it has another shape.
 */
function nullableRegexPattern(condition: string, name: string): string {
  const flat = condition.replace(/\s+/g, '');
  const isNull = `(?:var\\.${name}==null|null==var\\.${name})`;
  const match = `can\\(regex\\("((?:[^"\\\\]|\\\\.)*)",var\\.${name}\\)\\)`;
  const shaped =
    new RegExp(`^${isNull}\\|\\|${match}$`).exec(flat) ??
    new RegExp(`^${match}\\|\\|${isNull}$`).exec(flat);
  if (shaped === null) {
    return `the condition is not var.${name} == null || can(regex("<pattern>", var.${name})): ${condition}`;
  }
  return hclUnescape(shaped[1] ?? '');
}

describe("infra: the root takes the workloads' first images as nullable digest variables (046 Q116; amends D5, D9, Q46)", () => {
  it.each(ROOT_IMAGE_VARIABLES)(
    'the root declares %s once, with type = string and default = null',
    (name) => {
      const found = rootBlocks('variable', name);
      expect(found, `variable "${name}" declared once in the root`).toHaveLength(1);
      expect(flatSource(found[0], 'type'), `variable "${name}" type`).toBe('string');
      expect(flatSource(found[0], 'default'), `variable "${name}" default`).toBe('null');
    },
  );

  it.each(ROOT_IMAGE_VARIABLES)(
    '%s has one validation that accepts null or <registry>.azurecr.io/<repository>@sha256:<64 hex>',
    (name) => {
      const variable = rootBlocks('variable', name)[0];
      expect(variable, `variable "${name}" declared in the root`).toBeDefined();
      const validations = variable === undefined ? [] : childBlocks(variable.body, 'validation');
      expect(validations, `variable "${name}" has one validation`).toHaveLength(1);
      const condition =
        validations[0] === undefined
          ? ''
          : (attribute(validations[0].body, 'condition')?.source ?? '');
      expect(nullableRegexPattern(condition, name), `variable "${name}" validation`).toBe(
        IMAGE_DIGEST_PATTERN,
      );
    },
  );

  it('the validation pattern accepts a registry digest reference and rejects a tag, a short digest and another registry', () => {
    const pattern = new RegExp(IMAGE_DIGEST_PATTERN);
    const digest = 'a'.repeat(64);
    expect(pattern.test(`tayzusandboxacr.azurecr.io/tayzu-api@sha256:${digest}`)).toBe(true);
    expect(pattern.test('tayzusandboxacr.azurecr.io/tayzu-api:master')).toBe(false);
    expect(pattern.test(`tayzusandboxacr.azurecr.io/tayzu-api@sha256:${'a'.repeat(63)}`)).toBe(
      false,
    );
    expect(pattern.test(`docker.io/tayzu-api@sha256:${digest}`)).toBe(false);
    expect(pattern.test(`tayzusandboxacr.azurecr.io/tayzu-api:master@sha256:${digest}`)).toBe(
      false,
    );
  });

  it('the validation reader is not vacuous: it reads a compliant condition and rejects other shapes', () => {
    const conditionOf = (condition: string): string => {
      const body = parseHcl(
        `variable "application_image" {\n  type    = string\n  default = null\n\n  validation {\n    condition     = ${condition}\n    error_message = "x"\n  }\n}\n`,
      );
      const variable = childBlocks(body, 'variable', 'application_image')[0];
      const validation =
        variable === undefined ? undefined : childBlocks(variable.body, 'validation')[0];
      return validation === undefined
        ? ''
        : (attribute(validation.body, 'condition')?.source ?? '');
    };
    const hclPattern = IMAGE_DIGEST_PATTERN.replace(/\\/g, '\\\\');
    expect(
      nullableRegexPattern(
        conditionOf(
          `var.application_image == null || can(regex("${hclPattern}", var.application_image))`,
        ),
        'application_image',
      ),
    ).toBe(IMAGE_DIGEST_PATTERN);
    expect(
      nullableRegexPattern(
        conditionOf(
          `can(regex("${hclPattern}", var.application_image)) || null == var.application_image`,
        ),
        'application_image',
      ),
    ).toBe(IMAGE_DIGEST_PATTERN);
    expect(
      nullableRegexPattern(
        conditionOf(`can(regex("${hclPattern}", var.application_image))`),
        'application_image',
      ),
    ).not.toBe(IMAGE_DIGEST_PATTERN);
    expect(
      nullableRegexPattern(
        conditionOf(`var.application_image == null || can(regex("^.*$", var.application_image))`),
        'application_image',
      ),
    ).not.toBe(IMAGE_DIGEST_PATTERN);
  });

  it('the root passes application_image to api_image and job_image, and cerbos_image and otel_collector_image to theirs', () => {
    const containers = rootBlocks('module', 'containers');
    expect(containers, 'the root declares module "containers" once').toHaveLength(1);
    const wired = ROOT_IMAGE_WIRING.map(([input]) => [input, flatSource(containers[0], input)]);
    expect(wired).toEqual(ROOT_IMAGE_WIRING.map(([input, variable]) => [input, `var.${variable}`]));
  });

  it('no variables file of the root sets application_image, cerbos_image or otel_collector_image', () => {
    const files = [
      ...readdirSync(ENVIRONMENTS_DIR).map((entry) => join(ENVIRONMENTS_DIR, entry)),
      ...readdirSync(INFRA_DIR).map((entry) => join(INFRA_DIR, entry)),
    ].filter((path) => /\.tfvars(?:\.json)?$/.test(path));
    expect(files.length, 'the environments variables files are read').toBeGreaterThan(0);
    const setting: string[] = [];
    for (const path of files) {
      const text = readFileSync(path, 'utf8');
      const keys = path.endsWith('.json')
        ? Object.keys(JSON.parse(text) as Record<string, unknown>)
        : [...text.matchAll(/^\s*([A-Za-z_][\w-]*)\s*=/gm)].map((m) => m[1] ?? '');
      for (const name of ROOT_IMAGE_VARIABLES) {
        if (keys.includes(name)) setting.push(`${relative(REPO_ROOT, path)}: ${name}`);
      }
    }
    expect(setting, 'variables files that set an image').toEqual([]);
  });
});
