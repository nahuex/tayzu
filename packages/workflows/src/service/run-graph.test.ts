/** The graph that a run gives (008 design D6): what people can read, and never the configuration. */
import { describe, expect, it } from 'vitest';

import { graphOf } from './run-graph.js';

const DEFINITION = {
  identifier: 'deploy',
  title: 'Deploy',
  nodes: [
    { identifier: 'form', config: { type: 'SELF_SERVE_TRIGGER', permissions: { roles: ['x'] } } },
    {
      identifier: 'check',
      title: 'Is it production?',
      config: {
        type: 'CONDITION',
        outlets: [
          { identifier: 'yes', title: 'Production', expression: '.secrets.a == "b"' },
          { identifier: 'no', expression: 'true' },
        ],
      },
    },
    {
      identifier: 'ask',
      title: 'Ask',
      config: {
        type: 'INPUT',
        description: 'private',
        userInputs: {
          buttons: [
            { identifier: 'approve', label: 'Approve' },
            { identifier: 'reject', label: 'Reject' },
          ],
        },
        outlets: [
          { evaluationMethod: 'button', identifier: 'approve' },
          { evaluationMethod: 'button', identifier: 'reject', title: 'Not now' },
        ],
      },
    },
    {
      identifier: 'hook',
      config: { type: 'WEBHOOK', url: 'https://example.com/{{ .secrets.K }}' },
    },
  ],
  connections: [
    { sourceIdentifier: 'form', targetIdentifier: 'check' },
    { sourceIdentifier: 'check', targetIdentifier: 'ask', sourceOutletIdentifier: 'yes' },
    { sourceIdentifier: 'check', targetIdentifier: 'hook', sourceOutletIdentifier: 'no' },
    { sourceIdentifier: 'check', targetIdentifier: 'hook', fallback: true },
    { sourceIdentifier: 'ask', targetIdentifier: 'hook', sourceOutletIdentifier: 'approve' },
    { sourceIdentifier: 'ask', targetIdentifier: 'hook', sourceOutletIdentifier: 'reject' },
  ],
};

describe('graphOf', () => {
  it('has each step and connection, in their order, and nothing else', () => {
    expect(graphOf(DEFINITION, 'form')).toEqual({
      steps: [
        { node: 'form', title: null, type: 'SELF_SERVE_TRIGGER' },
        { node: 'check', title: 'Is it production?', type: 'CONDITION' },
        { node: 'ask', title: 'Ask', type: 'INPUT' },
        { node: 'hook', title: null, type: 'WEBHOOK' },
      ],
      connections: [
        { source: 'form', target: 'check', outlet: null, outletTitle: null, fallback: false },
        {
          source: 'check',
          target: 'ask',
          outlet: 'yes',
          outletTitle: 'Production',
          fallback: false,
        },
        { source: 'check', target: 'hook', outlet: 'no', outletTitle: null, fallback: false },
        { source: 'check', target: 'hook', outlet: null, outletTitle: null, fallback: true },
        {
          source: 'ask',
          target: 'hook',
          outlet: 'approve',
          outletTitle: 'Approve',
          fallback: false,
        },
        {
          source: 'ask',
          target: 'hook',
          outlet: 'reject',
          outletTitle: 'Not now',
          fallback: false,
        },
      ],
    });
  });

  it('has no connections when the definition has none', () => {
    expect(graphOf({ nodes: [DEFINITION.nodes[0]] }, 'form')).toEqual({
      steps: [{ node: 'form', title: null, type: 'SELF_SERVE_TRIGGER' }],
      connections: [],
    });
  });

  it.each([
    ['nothing', null],
    ['no list of nodes', { nodes: {} }],
    ['a node with no type', { nodes: [{ identifier: 'a', config: {} }] }],
    ['a connection with no end', { nodes: [], connections: [{ sourceIdentifier: 'a' }] }],
  ])('is null for one that cannot be read: %s', (_case, definition) => {
    expect(graphOf(definition, 'form')).toBeNull();
  });

  it('has only what the trigger of the run leads to: who sees the run may not start the others', () => {
    const other = {
      ...DEFINITION,
      nodes: [
        ...DEFINITION.nodes,
        { identifier: 'secret-form', title: 'Only for us', config: { type: 'SELF_SERVE_TRIGGER' } },
        { identifier: 'purge', title: 'Purge it', config: { type: 'WEBHOOK' } },
      ],
      connections: [
        { sourceIdentifier: 'secret-form', targetIdentifier: 'purge' },
        { sourceIdentifier: 'purge', targetIdentifier: 'hook' },
        ...DEFINITION.connections,
      ],
    };

    expect(graphOf(other, 'form')).toEqual(graphOf(DEFINITION, 'form'));
    expect(graphOf(other, 'secret-form')?.steps.map(({ node }) => node)).toEqual([
      'hook',
      'secret-form',
      'purge',
    ]);
  });

  it('is null when the trigger is not in it', () => {
    expect(graphOf(DEFINITION, 'gone')).toBeNull();
  });
});
