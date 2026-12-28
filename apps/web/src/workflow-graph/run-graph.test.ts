/**
 * What the graph of a run shows of each step and of each connection (008 task 5.3, design D6; delta
 * spec catalog-ui-core, "The graph of a run").
 */
import { describe, expect, it } from 'vitest';

import {
  nodeFixture,
  runFixture,
  type NodeFixture,
  type RunFixture,
} from '../__fixtures__/workflows-server.js';

import { runGraphOf } from './run-graph.js';

type RunGraph = NonNullable<RunFixture['graph']>;
type Connection = RunGraph['connections'][number];

const connection = (
  source: string,
  target: string,
  change: Partial<Connection> = {},
): Connection => ({ source, target, outlet: null, outletTitle: null, fallback: false, ...change });

/** A form, a condition with two ways and a fallback, and a step for each one. */
const GRAPH: RunGraph = {
  steps: [
    { node: 'form', title: 'Form', type: 'SELF_SERVE_TRIGGER' },
    { node: 'check', title: 'Check', type: 'CONDITION' },
    { node: 'notify', title: 'Notify', type: 'WEBHOOK' },
    { node: 'record', title: null, type: 'UPSERT_ENTITY' },
    { node: 'ask', title: 'Ask', type: 'INPUT' },
  ],
  connections: [
    connection('form', 'check'),
    connection('check', 'notify', { outlet: 'yes', outletTitle: 'Yes' }),
    connection('check', 'record', { outlet: 'no' }),
    connection('check', 'ask', { fallback: true }),
  ],
};

const check = (change: Partial<NodeFixture> = {}): NodeFixture =>
  nodeFixture({ node: 'check', title: 'Check', type: 'CONDITION', outlet: 'yes', ...change });

function read(change: Partial<RunFixture> = {}) {
  const found = runGraphOf(runFixture({ graph: GRAPH, ...change }));
  if (found === undefined) throw new Error('The run has no graph');
  return found;
}

const statesOf = (change: Partial<RunFixture>): Readonly<Record<string, string>> =>
  Object.fromEntries(read(change).steps.map(({ identifier, state }) => [identifier, state]));

/** `source>target` of the ones that the run followed. */
const followedIn = (change: Partial<RunFixture>): readonly string[] =>
  read(change)
    .connections.filter(({ isFollowed }) => isFollowed)
    .map(({ source, target }) => `${source}>${target}`);

describe('there is no graph', () => {
  it('when the run has none', () => {
    expect(runGraphOf(runFixture({ graph: null }))).toBeUndefined();
  });

  it('when its trigger is not in it', () => {
    expect(runGraphOf(runFixture({ graph: GRAPH, trigger: 'gone' }))).toBeUndefined();
  });
});

describe('what it has', () => {
  it('is each step with its title or its identifier, and each connection with its label', () => {
    const { steps, connections } = read({ nodes: [check(), nodeFixture()] });

    expect(steps).toEqual([
      { identifier: 'form', title: 'Form', type: 'SELF_SERVE_TRIGGER', state: 'succeeded' },
      { identifier: 'check', title: 'Check', type: 'CONDITION', state: 'succeeded' },
      { identifier: 'notify', title: 'Notify', type: 'WEBHOOK', state: 'succeeded' },
      { identifier: 'record', title: 'record', type: 'UPSERT_ENTITY', state: 'notDone' },
      { identifier: 'ask', title: 'Ask', type: 'INPUT', state: 'notDone' },
    ]);
    const plain = { label: null, fallback: false, isFollowed: false };
    expect(connections).toEqual([
      { ...plain, index: 0, source: 'form', target: 'check', isFollowed: true },
      { ...plain, index: 1, source: 'check', target: 'notify', label: 'Yes', isFollowed: true },
      { ...plain, index: 2, source: 'check', target: 'record', label: 'no' },
      { ...plain, index: 3, source: 'check', target: 'ask', fallback: true },
    ]);
  });

  it('is only what the trigger of the run leads to', () => {
    const { steps, connections } = read({
      graph: {
        steps: [
          { node: 'nightly', title: 'Every night', type: 'SCHEDULE_TRIGGER' },
          { node: 'clean', title: 'Clean', type: 'WEBHOOK' },
          ...GRAPH.steps,
        ],
        connections: [
          ...GRAPH.connections,
          connection('nightly', 'clean'),
          connection('nightly', 'notify'),
          connection('clean', 'notify'),
        ],
      },
    });

    const identifiers = steps.map(({ identifier }) => identifier);
    expect(identifiers).toEqual(['form', 'check', 'notify', 'record', 'ask']);
    expect(connections.map(({ source, target }) => [source, target])).toEqual([
      ['form', 'check'],
      ['check', 'notify'],
      ['check', 'record'],
      ['check', 'ask'],
    ]);
  });
});

describe('the state of a step', () => {
  it.each([
    ['succeeded', null, 'succeeded'],
    ['failed', 'http_status', 'failed'],
    ['failed', 'run_cancelled', 'cancelled'],
    // The workflow that it called was cancelled, and not this run.
    ['failed', 'workflow_cancelled', 'failed'],
    ['waiting', null, 'waiting'],
    ['started', null, 'started'],
  ] as const)('of one that %s with the reason %s is %s', (state, reason, expected) => {
    expect(statesOf({ nodes: [check({ state, reason })] })).toMatchObject({ check: expected });
  });

  it('is the one of its last try, in any order', () => {
    const first = check({ state: 'failed', reason: 'timeout', attempt: 1 });
    const second = check({ attempt: 2 });

    expect(statesOf({ nodes: [first, second] })).toMatchObject({ check: 'succeeded' });
    expect(statesOf({ nodes: [second, first] })).toMatchObject({ check: 'succeeded' });
  });

  it.each(['succeeded', 'failed', 'cancelled'] as const)(
    'is not done for the ones with no try of a run that %s',
    (state) => {
      expect(statesOf({ state })).toEqual({
        form: 'succeeded',
        check: 'notDone',
        notify: 'notDone',
        record: 'notDone',
        ask: 'notDone',
      });
    },
  );

  it.each(['queued', 'running', 'waiting'] as const)(
    'is not started for the ones with no try of a run that is %s',
    (state) => {
      expect(statesOf({ state, finishedAt: null })).toEqual({
        form: 'succeeded',
        check: 'notStarted',
        notify: 'notStarted',
        record: 'notStarted',
        ask: 'notStarted',
      });
    },
  );
});

describe('a connection is followed', () => {
  const notify = nodeFixture();
  const record = nodeFixture({ node: 'record', type: 'UPSERT_ENTITY' });
  const ask = nodeFixture({ node: 'ask', type: 'INPUT' });

  it('from the trigger to a step that started', () => {
    const running = check({ state: 'started', finishedAt: null, outlet: null });

    expect(followedIn({ state: 'running', finishedAt: null, nodes: [running] })).toEqual([
      'form>check',
    ]);
    expect(followedIn({ nodes: [] })).toEqual([]);
  });

  it('by the outlet of the last try of its source, and by no other', () => {
    // All have a try: another step can lead to them.
    const nodes = [check({ outlet: 'no', attempt: 2 }), check(), notify, record, ask];

    expect(followedIn({ nodes })).toEqual(['form>check', 'check>record']);
  });

  it('by the fallback when that try has no outlet', () => {
    const nodes = [check({ outlet: null }), notify, record, ask];

    expect(followedIn({ nodes })).toEqual(['form>check', 'check>ask']);
  });

  it('only when its target has a try', () => {
    expect(followedIn({ nodes: [check()] })).toEqual(['form>check']);
  });

  it('only when its source has a try that ended', () => {
    const graph: RunGraph = {
      steps: GRAPH.steps,
      connections: [
        connection('form', 'notify'),
        connection('form', 'record'),
        connection('notify', 'record'),
      ],
    };
    const waiting = nodeFixture({ state: 'waiting', finishedAt: null });
    const run = { graph, state: 'waiting', finishedAt: null } as const;

    expect(followedIn({ ...run, nodes: [waiting, record] })).toEqual([
      'form>notify',
      'form>record',
    ]);
    expect(followedIn({ ...run, nodes: [notify, record] })).toEqual([
      'form>notify',
      'form>record',
      'notify>record',
    ]);
    // It failed, and the run went on.
    const failed = nodeFixture({ state: 'failed', reason: 'http_status' });
    expect(followedIn({ ...run, nodes: [failed, record] })).toContain('notify>record');
    expect(followedIn({ ...run, nodes: [record] })).toEqual(['form>record']);
  });
});
