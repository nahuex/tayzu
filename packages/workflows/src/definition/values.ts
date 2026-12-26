/** The parts of a definition that have expressions: a jq, a text with templates, or any JSON. */
import { readJqSource } from '@tayzu/expressions';

import { WORKFLOW_LIMITS } from './limits.js';
import { childPath, mapNamed, readText, refuse } from './read.js';
import {
  assertAllowed,
  parseTemplate,
  renderTemplate,
  type ExpressionAt,
  type Template,
} from './template.js';

/** Any JSON with templates in its texts. The names of its objects are as they were written. */
export type TemplateValue =
  | { readonly type: 'literal'; readonly value: number | boolean | null }
  | { readonly type: 'template'; readonly template: Template }
  | { readonly type: 'list'; readonly items: readonly TemplateValue[] }
  | { readonly type: 'object'; readonly fields: Readonly<Record<string, TemplateValue>> };

export interface ReadTemplateOptions {
  /** Only in what goes to a webhook: anywhere else, it would be stored in clear. */
  readonly secrets: boolean;
}

/** A jq with no braces around. */
export function readExpression(value: unknown, path: string): ExpressionAt {
  const text = readText(value, path);
  if (text.length > WORKFLOW_LIMITS.expressionLength) refuse(path, 'Is too long');
  const { code, usesForbiddenName, contained } = readJqSource(text);
  if (code.trim() === '') refuse(path, 'Is empty');
  if (!contained) refuse(path, 'Does not close what it opens, or is nested too deep');
  assertAllowed({ code, usesForbiddenName }, path);
  return { path, code };
}

export function readTemplate(
  value: unknown,
  path: string,
  { secrets }: ReadTemplateOptions,
): Template {
  const template = parseTemplate(readText(value, path), path);
  if (!secrets && template.parts.some((part) => part.type === 'secret')) {
    refuse(path, 'A secret is allowed only in the address, the headers and the body of a webhook');
  }
  return template;
}

export function readTemplateValue(
  value: unknown,
  path: string,
  options: ReadTemplateOptions,
): TemplateValue {
  if (typeof value === 'string') {
    return { type: 'template', template: readTemplate(value, path, options) };
  }
  if (Array.isArray(value)) {
    const items = value.map((item, index) =>
      readTemplateValue(item, childPath(path, index), options),
    );
    return { type: 'list', items };
  }
  if (typeof value === 'object' && value !== null) {
    const fields = mapNamed(value, path, (item, at) => readTemplateValue(item, at, options));
    return { type: 'object', fields };
  }
  // `parseDefinition` starts from JSON, so there is nothing else.
  return { type: 'literal', value: value as number | boolean | null };
}

export function templatesIn(value: TemplateValue): readonly Template[] {
  switch (value.type) {
    case 'literal':
      return [];
    case 'template':
      return [value.template];
    case 'list':
      return value.items.flatMap(templatesIn);
    case 'object':
      return Object.values(value.fields).flatMap(templatesIn);
  }
}

/** The code of every expression in `value`. */
export function expressionsIn(value: TemplateValue): readonly string[] {
  return templatesIn(value).flatMap(({ parts }) =>
    parts.flatMap((part) => (part.type === 'expression' ? [part.code] : [])),
  );
}

/** The secrets that `value` names. */
export function secretsIn(value: TemplateValue): readonly string[] {
  const names = templatesIn(value).flatMap(({ parts }) =>
    parts.flatMap((part) => (part.type === 'secret' ? [part.name] : [])),
  );
  return [...new Set(names)];
}

/** `values` has the result of each expression by its code. */
export function renderValue(
  value: TemplateValue,
  values: ReadonlyMap<string, unknown>,
  secrets?: ReadonlyMap<string, string>,
): unknown {
  switch (value.type) {
    case 'literal':
      return value.value;
    case 'template':
      return renderTemplate(value.template, values, secrets);
    case 'list':
      return value.items.map((item) => renderValue(item, values, secrets));
    case 'object':
      return Object.fromEntries(
        Object.entries(value.fields).map(([name, field]) => [
          name,
          renderValue(field, values, secrets),
        ]),
      );
  }
}
