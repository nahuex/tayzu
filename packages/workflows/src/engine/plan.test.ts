/**
 * Unit tests for task 5.1 of openspec/changes/archive/2026-12-26-006-workflow-engine-core (design D3): the scenarios of
 * "The graph decides what runs" that need no database. A node that ends the run never gets here.
 */
import { describe, expect, it } from 'vitest';

import {
  condition,
  graph,
  link,
  trigger,
  webhook,
  type Json,
} from '../definition/__fixtures__/definition.js';
import { parseDefinition } from '../definition/parse.js';
import { planRun, type NodeProgress } from './plan.js';

type Progress = Record<string, NodeProgress>;
type Step = [when: string, progress: Progress, ready: readonly string[], finished?: boolean];

const YES = { sourceOutletIdentifier: 'yes' };
const NO = { sourceOutletIdentifier: 'no' };
const FALLBACK = { fallback: true };
const OPEN: NodeProgress = { state: 'open' };
const DONE: NodeProgress = { state: 'done' };
const chose = (outlet: string): NodeProgress => ({ state: 'done', outlet });

function plan(definition: Json, progress: Progress, from = 'form') {
  return planRun(parseDefinition(definition), from, new Map(Object.entries(progress)));
}

function follows(definition: Json, steps: readonly Step[], from?: string): void {
  it.each(steps)('%s', (_when, progress, ready, finished = false) => {
    expect(plan(definition, progress, from)).toEqual({ ready, finished });
  });
}

describe('Two branches and a join', () => {
  const definition = graph(
    [trigger('form'), webhook('join'), webhook('b'), webhook('a')],
    [link('form', 'a'), link('form', 'b'), link('a', 'join'), link('b', 'join')],
  );
  follows(definition, [
    ['both branches start, in the order of the definition', {}, ['b', 'a']],
    ['the other one can still start', { a: OPEN }, ['b']],
    ['one is not enough', { a: DONE, b: OPEN }, []],
    ['it executes after both', { a: DONE, b: DONE }, ['join']],
    ['it does not start twice', { a: DONE, b: DONE, join: OPEN }, []],
    ['and only once', { a: DONE, b: DONE, join: DONE }, [], true],
  ]);
});

describe('A branch that was not chosen', () => {
  const definition = graph(
    [
      trigger('form'),
      condition('check', 'yes', 'no'),
      webhook('a'),
      webhook('b'),
      webhook('after-b'),
      webhook('common'),
    ],
    [
      link('form', 'check'),
      link('check', 'a', YES),
      link('check', 'b', NO),
      link('b', 'after-b'),
      link('a', 'common'),
      link('after-b', 'common'),
    ],
  );
  follows(definition, [
    ['nothing after the condition starts before it ends', { check: OPEN }, []],
    ['only the chosen one starts', { check: chose('yes') }, ['a']],
    ['the common one executes', { check: chose('yes'), a: DONE }, ['common']],
    ['the others never do', { check: chose('yes'), a: DONE, common: DONE }, [], true],
    ['the other outlet', { check: chose('no') }, ['b']],
    ['its whole branch', { check: chose('no'), b: DONE }, ['after-b']],
    ['and the common one', { check: chose('no'), b: DONE, 'after-b': DONE }, ['common']],
  ]);
});

describe('Two outlets that lead directly to the same node', () => {
  const definition = graph(
    [trigger('form'), condition('check', 'yes', 'no'), webhook('common'), webhook('more')],
    [
      link('form', 'check'),
      link('check', 'common', YES),
      link('check', 'common', NO),
      link('check', 'more', YES),
    ],
  );
  follows(definition, [
    [
      'every connection of the chosen outlet is followed',
      { check: chose('yes') },
      ['common', 'more'],
    ],
    ['and none of the other', { check: chose('no') }, ['common']],
  ]);
});

describe('No outlet matches', () => {
  const nodes = [trigger('form'), condition('check', 'yes'), webhook('a'), webhook('b')];
  const connections = [link('form', 'check'), link('check', 'a', YES)];

  describe('without a fallback', () => {
    follows(graph(nodes, [...connections, link('a', 'b')]), [
      ['the path ends', { check: DONE }, [], true],
    ]);
  });
  describe('without a fallback, and another path', () => {
    follows(graph(nodes, [...connections, link('form', 'b')]), [
      ['the run waits for the other', { check: DONE, b: OPEN }, []],
      ['and then ends', { check: DONE, b: DONE }, [], true],
    ]);
  });
  describe('with a fallback', () => {
    follows(graph(nodes, [...connections, link('check', 'b', FALLBACK)]), [
      ['it is followed', { check: DONE }, ['b']],
      ['and not when an outlet matched', { check: chose('yes') }, ['a']],
    ]);
  });
});

describe('A node that asks people (055 task 4.2, design D1)', () => {
  const button = (identifier: string): Json => ({ identifier, label: identifier });
  const outlet = (identifier: string): Json => ({
    evaluationMethod: 'button',
    identifier,
    numOfResponders: 1,
  });
  const ask: Json = {
    identifier: 'ask',
    config: {
      type: 'INPUT',
      description: 'Deploy?',
      userInputs: { properties: {}, buttons: [button('yes'), button('no')] },
      outlets: [outlet('yes'), outlet('no')],
      responders: { roles: ['admin'] },
      onTimeout: 'continue',
    },
  };
  const nodes = [trigger('form'), ask, webhook('a'), webhook('b'), webhook('late')];
  const connections = [link('form', 'ask'), link('ask', 'a', YES), link('ask', 'b', NO)];

  describe('with a fallback', () => {
    follows(graph(nodes, [...connections, link('ask', 'late', FALLBACK)]), [
      ['nothing after it starts while it waits', { ask: OPEN }, []],
      ['only the outlet of the button is followed', { ask: chose('yes') }, ['a']],
      ['and the run ends after it', { ask: chose('yes'), a: DONE }, [], true],
      ['or the other outlet', { ask: chose('no') }, ['b']],
      ['the fallback when nobody answered', { ask: DONE }, ['late']],
    ]);
  });
  describe('without a fallback', () => {
    follows(graph([...nodes.slice(0, 4)], connections), [
      ['nobody answered: the path ends', { ask: DONE }, [], true],
    ]);
  });
});

describe('A failure that does not matter', () => {
  const definition = graph(
    [trigger('form'), webhook('hook', { onFailure: 'continue' }), webhook('next')],
    [link('form', 'hook'), link('hook', 'next')],
  );
  follows(definition, [['the next nodes execute', { hook: DONE }, ['next']]]);
});

describe('Nodes that only other triggers reach', () => {
  const definition = graph(
    [trigger('form'), trigger('other'), webhook('only-other'), webhook('shared')],
    [link('form', 'shared'), link('other', 'only-other'), link('only-other', 'shared')],
  );
  describe('from the first trigger', () => {
    follows(definition, [
      ['they do not take part, and nobody waits for them', {}, ['shared']],
      ['nor does the end', { shared: DONE }, [], true],
    ]);
  });
  describe('from the other trigger', () => {
    follows(
      definition,
      [
        ['its own path starts', {}, ['only-other']],
        ['and goes on', { 'only-other': DONE }, ['shared']],
      ],
      'other',
    );
  });
});
