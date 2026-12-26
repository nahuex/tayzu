/**
 * Unit tests for tasks 3.2 and 3.4 of openspec/changes/archive/2026-12-26-006-workflow-engine-core (design D2, D3): the
 * connections of a definition, and the outputs that a node may name. All through `parseDefinition`.
 *
 * Where the design says only that a connection is wrong, the test accepts its path or one inside it.
 */
import { describe, expect, it } from 'vitest';

import {
  condition,
  expectInvalid,
  graph,
  link,
  trigger,
  webhook,
  type Json,
} from './__fixtures__/definition.js';
import { parseDefinition } from './parse.js';

const YES = { sourceOutletIdentifier: 'yes' };
const NO = { sourceOutletIdentifier: 'no' };
const FALLBACK = { fallback: true };

const at = (index: number) => new RegExp(`^/connections/${String(index)}(/|$)`);

/** `form` -> `check` (yes, no) and the webhooks `a`, `b` and `c`, with `connections` after the first. */
function checked(...connections: readonly Json[]): Json {
  return graph(
    [trigger('form'), condition('check', 'yes', 'no'), webhook('a'), webhook('b'), webhook('c')],
    [link('form', 'check'), ...connections],
  );
}

/** `form` and the webhooks `a`, `b` and `c`. */
function plain(...connections: readonly Json[]): Json {
  return graph([trigger('form'), webhook('a'), webhook('b'), webhook('c')], connections);
}

describe('the connections (3.2)', () => {
  it.each<[string, Json]>([
    [
      'several connections of one outlet, and a fallback',
      checked(link('check', 'a', YES), link('check', 'b', YES), link('check', 'c', FALLBACK)),
    ],
    [
      'branches that join',
      checked(link('check', 'a', YES), link('check', 'b', NO), link('a', 'c'), link('b', 'c')),
    ],
    ['a trigger to several nodes', plain(link('form', 'a'), link('form', 'b'), link('form', 'c'))],
    ['connections in any order', plain(link('b', 'c'), link('a', 'b'), link('form', 'a'))],
  ])('accepts %s', (_name, input) => {
    expect(() => parseDefinition(input)).not.toThrow();
  });

  it.each<[string, Json, string | RegExp]>([
    [
      'a source that does not exist',
      plain(link('form', 'a'), link('nobody', 'b')),
      '/connections/1/sourceIdentifier',
    ],
    [
      'a target that does not exist',
      plain(link('form', 'a'), link('a', 'toString')),
      '/connections/1/targetIdentifier',
    ],
    ['a connection into a trigger', plain(link('form', 'a'), link('a', 'form')), at(1)],
    ['a node connected to itself', plain(link('form', 'a'), link('a', 'a')), at(1)],
    ['a connection twice', plain(link('form', 'a'), link('form', 'a')), at(1)],
    ['an outlet of a node that is not a condition', plain(link('form', 'a', YES)), at(0)],
    ['a fallback of a node that is not a condition', plain(link('form', 'a', FALLBACK)), at(0)],
    ['a condition with no outlet', checked(link('check', 'a')), at(1)],
    [
      'a condition with an outlet and a fallback',
      checked(link('check', 'a', { ...YES, ...FALLBACK })),
      at(1),
    ],
    [
      'an outlet that does not exist',
      checked(link('check', 'a', { sourceOutletIdentifier: 'maybe' })),
      '/connections/1/sourceOutletIdentifier',
    ],
    ['two fallbacks', checked(link('check', 'a', FALLBACK), link('check', 'b', FALLBACK)), at(2)],
  ])('refuses %s', (_name, input, path) => {
    expectInvalid(() => parseDefinition(input), path);
  });

  it.each([
    ['two nodes with one identifier', 'form'],
    ['a node with the name of the trigger that fired', 'trigger'],
  ])('refuses %s', (_name, identifier) => {
    const input = graph([trigger('form'), webhook(identifier)], [link('form', identifier)]);
    expectInvalid(() => parseDefinition(input), '/nodes/1/identifier');
  });

  it('refuses a definition with no trigger', () => {
    expectInvalid(() => parseDefinition(graph([webhook('a')], [])), '/nodes');
    expectInvalid(() => parseDefinition(graph([], [])), '/nodes');
  });
});

describe('A cycle (3.2)', () => {
  it('fails at the connection that goes back to a node before', () => {
    const forward = [link('form', 'a'), link('a', 'b'), link('b', 'c')];
    expectInvalid(() => parseDefinition(plain(...forward, link('c', 'a'))), '/connections/3');
    // The order of the list does not decide which one goes back.
    expectInvalid(() => parseDefinition(plain(link('c', 'a'), ...forward)), '/connections/0');
  });
});

describe('A node that nothing reaches (3.2)', () => {
  it('fails at that node', () => {
    const input = plain(link('form', 'a'), link('a', 'c'));
    expectInvalid(() => parseDefinition(input), '/nodes/2');
  });
});

describe('A name that does not exist (3.4)', () => {
  /** `form` -> `a` -> `b`, and `form` -> `c`, with `text` in the body of `b`. */
  function naming(text: string): Json {
    return graph(
      [trigger('form'), webhook('a'), webhook('b', { body: { text } }), webhook('c')],
      [link('form', 'a'), link('a', 'b'), link('form', 'c')],
    );
  }

  it.each([
    '{{ .outputs.trigger.x }}',
    '{{ .outputs.form.x }}',
    '{{ .outputs.a.x }}',
    '{{ .outputs["a"].x }}',
    '{{ .outputs[.workflow.identifier] }}',
  ])('accepts %s, which comes before', (text) => {
    expect(() => parseDefinition(naming(text))).not.toThrow();
  });

  it.each([
    ['a node that does not exist', '{{ .outputs.nobody.x }}'],
    ['a node that does not exist, in brackets', 'a {{ .outputs["nobody"].x }}'],
    ['a name of every object', '{{ .outputs.constructor }}'],
    ['a node of another branch', '{{ .outputs.c.x }}'],
    ['the node itself', '{{ .outputs.b.x }}'],
    ['a second one, after one that is right', '{{ .outputs.a.x + .outputs["c"].x }}'],
  ])('refuses the output of %s', (_name, text) => {
    expectInvalid(() => parseDefinition(naming(text)), '/nodes/2/config/body/text');
  });

  it('refuses the output of a node that comes after', () => {
    const nodes = [trigger('form'), webhook('a', { body: '{{ .outputs.b }}' }), webhook('b')];
    const input = graph(nodes, [link('form', 'a'), link('a', 'b')]);
    expectInvalid(() => parseDefinition(input), '/nodes/1/config/body');
  });

  it('refuses it in a condition too', () => {
    const check = {
      identifier: 'check',
      config: { type: 'CONDITION', outlets: [{ identifier: 'yes', expression: '.outputs.a.x' }] },
    };
    const nodes = [trigger('form'), check, webhook('a')];
    const input = graph(nodes, [link('form', 'check'), link('check', 'a', YES)]);
    expectInvalid(() => parseDefinition(input), '/nodes/1/config/outlets/0/expression');
  });

  it('refuses any output in the condition of a trigger, which has none before', () => {
    const changed = {
      identifier: 'changed',
      config: {
        type: 'EVENT_TRIGGER',
        event: { type: 'ENTITY_CREATED', blueprintIdentifier: 'service' },
        condition: { type: 'JQ', expressions: ['.diff.after != null', '.outputs.trigger.x'] },
      },
    };
    const input = graph([changed, webhook('a')], [link('changed', 'a')]);
    expectInvalid(() => parseDefinition(input), '/nodes/0/config/condition/expressions/1');
  });
});
