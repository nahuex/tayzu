/** The graph of a definition (008 task 2.3, design D1). */
import { describe, expect, it } from 'vitest';

import { readGraph } from './graph.js';

function node(identifier: string, config: object = { type: 'WEBHOOK' }, rest: object = {}) {
  return { identifier, config, ...rest };
}

function link(sourceIdentifier: string, targetIdentifier: string, rest: object = {}) {
  return { sourceIdentifier, targetIdentifier, ...rest };
}

const BUTTONS = [
  { identifier: 'approve', label: 'Go ahead' },
  { identifier: 'reject', label: 'Stop' },
];

describe('the steps', () => {
  it.each([
    'SELF_SERVE_TRIGGER',
    'EVENT_TRIGGER',
    'SCHEDULE_TRIGGER',
    'WORKFLOW_TRIGGER',
    'WORKFLOW_RUN_CONCLUDED_TRIGGER',
    'WEBHOOK',
    'UPSERT_ENTITY',
    'EXECUTE_WORKFLOW',
    'OF_A_NEWER_VERSION',
  ])('draws a %s with no outlets and no fallback', (type) => {
    const config = { type, outlets: [{ identifier: 'yes' }], onTimeout: 'continue' };

    expect(readGraph({ nodes: [node('one', config, { title: 'One' })] })).toEqual({
      steps: [{ identifier: 'one', title: 'One', type, index: 0, outlets: [], hasFallback: false }],
      connections: [],
    });
  });

  it('keeps the order of the definition, with the index of each step', () => {
    const graph = readGraph({ nodes: [node('b'), node('c'), node('a')], connections: [] });

    expect(graph?.steps.map(({ identifier, index }) => [identifier, index])).toEqual([
      ['b', 0],
      ['c', 1],
      ['a', 2],
    ]);
  });

  it.each([
    ['absent', {}],
    ['empty', { title: '' }],
    ['a number', { title: 7 }],
    ['null', { title: null }],
  ])('uses the identifier when the title is %s', (_case, rest) => {
    const graph = readGraph({ nodes: [node('one', { type: 'WEBHOOK' }, rest)] });

    expect(graph?.steps[0]?.title).toBe('one');
  });

  it('gives a condition its outlets, with their title or their identifier, and a fallback', () => {
    const outlets = [
      { identifier: 'yes', title: 'It is', expression: 'true' },
      { identifier: 'no', expression: 'false' },
      { title: 'With no identifier' },
      { identifier: 3 },
      null,
    ];

    const graph = readGraph({ nodes: [node('one', { type: 'CONDITION', outlets })] });

    expect(graph?.steps[0]).toMatchObject({
      outlets: [
        { identifier: 'yes', title: 'It is' },
        { identifier: 'no', title: 'no' },
      ],
      hasFallback: true,
    });
  });

  it('names an outlet of an input by its title, then its button, then its identifier', () => {
    const outlets = [
      { identifier: 'approve', title: 'Approved' },
      { identifier: 'reject' },
      { identifier: 'later' },
    ];
    const config = { type: 'INPUT', userInputs: { buttons: BUTTONS }, outlets };

    expect(readGraph({ nodes: [node('one', config)] })?.steps[0]?.outlets).toEqual([
      { identifier: 'approve', title: 'Approved' },
      { identifier: 'reject', title: 'Stop' },
      { identifier: 'later', title: 'later' },
    ]);
  });

  it.each([
    ['absent', undefined],
    ['not a list', { approve: 'Go ahead' }],
    ['a list of something else', [null, 'approve', { identifier: 'approve' }]],
  ])('reads an input whose buttons are %s', (_case, buttons) => {
    const config = {
      type: 'INPUT',
      userInputs: { buttons },
      outlets: [{ identifier: 'approve' }],
    };

    expect(readGraph({ nodes: [node('one', config)] })?.steps[0]?.outlets).toEqual([
      { identifier: 'approve', title: 'approve' },
    ]);
  });

  it.each([
    ['continue', true],
    ['fail', false],
    [undefined, false],
  ])('an input with onTimeout %s: has a fallback, %s', (onTimeout, hasFallback) => {
    const graph = readGraph({ nodes: [node('one', { type: 'INPUT', onTimeout })] });

    expect(graph?.steps[0]).toMatchObject({ outlets: [], hasFallback });
  });

  it.each(['CONDITION', 'INPUT'])('draws a %s whose outlets are not a list', (type) => {
    const graph = readGraph({ nodes: [node('one', { type, outlets: 'yes' })] });

    expect(graph?.steps[0]?.outlets).toEqual([]);
  });

  it('reads objects with no prototype, and steps named as something of every object', () => {
    const bare = (value: object): object => Object.assign(Object.create(null) as object, value);
    const nodes = ['constructor', 'toString'].map((name) =>
      bare({ identifier: name, config: bare({ type: 'WEBHOOK' }) }),
    );

    const graph = readGraph(bare({ nodes, connections: [bare(link('constructor', 'toString'))] }));

    expect(graph?.steps.map(({ identifier }) => identifier)).toEqual(['constructor', 'toString']);
    expect(graph?.connections).toHaveLength(1);
  });
});

describe('the connections', () => {
  const nodes = [
    node('check', { type: 'CONDITION', outlets: [{ identifier: 'yes' }] }),
    node('a'),
    node('b'),
  ];

  it('reads the outlet and the fallback', () => {
    const connections = [
      link('check', 'a', { sourceOutletIdentifier: 'yes' }),
      link('check', 'b', { fallback: true }),
      link('a', 'b'),
    ];

    expect(readGraph({ nodes, connections })?.connections).toEqual([
      { index: 0, source: 'check', target: 'a', outlet: 'yes', fallback: false },
      { index: 1, source: 'check', target: 'b', outlet: null, fallback: true },
      { index: 2, source: 'a', target: 'b', outlet: null, fallback: false },
    ]);
  });

  it('takes only a text as an outlet, and only true as a fallback', () => {
    const connections = [link('check', 'a', { sourceOutletIdentifier: 1, fallback: 'true' })];

    expect(readGraph({ nodes, connections })?.connections).toEqual([
      { index: 0, source: 'check', target: 'a', outlet: null, fallback: false },
    ]);
  });

  it('leaves out one to a step that does not exist, and the others keep their index', () => {
    const connections = [link('a', 'gone'), link('gone', 'a'), link('a', 'b')];

    expect(readGraph({ nodes, connections })?.connections).toEqual([
      { index: 2, source: 'a', target: 'b', outlet: null, fallback: false },
    ]);
  });

  it('draws a cycle, and a step that goes to itself, as they are', () => {
    const connections = [link('a', 'b'), link('b', 'a'), link('a', 'a')];

    const graph = readGraph({ nodes, connections });

    expect(graph?.connections.map(({ source, target }) => [source, target])).toEqual([
      ['a', 'b'],
      ['b', 'a'],
      ['a', 'a'],
    ]);
  });
});

describe('a definition that cannot be drawn', () => {
  it.each<[string, unknown]>([
    ['undefined', undefined],
    ['null', null],
    ['a text', '{}'],
    ['a list', []],
    ['an object with no nodes', {}],
    ['nodes that are not a list', { nodes: { one: node('one') } }],
    ['a node that is null', { nodes: [null] }],
    ['a node with no identifier', { nodes: [{ config: { type: 'WEBHOOK' } }] }],
    [
      'a node whose identifier is a number',
      { nodes: [{ identifier: 1, config: { type: 'WEBHOOK' } }] },
    ],
    ['a node with no config', { nodes: [{ identifier: 'one' }] }],
    ['a node whose config is a text', { nodes: [{ identifier: 'one', config: 'WEBHOOK' }] }],
    ['a node with no type', { nodes: [node('one', {})] }],
    ['a node whose type is a number', { nodes: [node('one', { type: 1 })] }],
    ['two nodes with the same identifier', { nodes: [node('one'), node('two'), node('one')] }],
    ['connections that are not a list', { nodes: [node('one')], connections: 'one' }],
    ['a connection that is null', { nodes: [node('one')], connections: [null] }],
    [
      'a connection with no source',
      { nodes: [node('one')], connections: [{ targetIdentifier: 'one' }] },
    ],
    [
      'a connection whose target is a number',
      { nodes: [node('one')], connections: [{ sourceIdentifier: 'one', targetIdentifier: 1 }] },
    ],
  ])('gives undefined for %s', (_case, definition) => {
    expect(readGraph(definition)).toBeUndefined();
  });

  it('is not one with no steps', () => {
    expect(readGraph({ nodes: [] })).toEqual({ steps: [], connections: [] });
  });
});
