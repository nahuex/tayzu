/** Where each step goes (008 task 2.2, design D2 and T3). */
import { describe, expect, it } from 'vitest';

import type { Graph } from './graph.js';
import { placeSteps, STEP_HEIGHT, STEP_WIDTH } from './place.js';

type Pair = readonly [source: string, target: string];

function graphOf(names: readonly string[], pairs: readonly Pair[] = []): Graph {
  return {
    steps: names.map((identifier, index) => ({
      identifier,
      title: identifier,
      type: 'WEBHOOK',
      index,
      outlets: [],
      hasFallback: false,
    })),
    connections: pairs.map(([source, target], index) => ({
      index,
      source,
      target,
      outlet: null,
      fallback: false,
    })),
  };
}

type Places = ReturnType<typeof placeSteps>;

function placeOf(places: Places, name: string) {
  const place = places.get(name);
  if (place === undefined) throw new Error(`${name} has no place`);
  return place;
}

/** Each step has a place, and no two of them share a point. */
function expectGoodPlaces(graph: Graph, places: Places) {
  const names = graph.steps.map(({ identifier }) => identifier);
  expect([...places.keys()].sort()).toEqual([...names].sort());
  const overlaps: string[] = [];
  for (const [index, name] of names.entries()) {
    const one = placeOf(places, name);
    expect(Number.isFinite(one.x) && Number.isFinite(one.y)).toBe(true);
    for (const other of names.slice(index + 1)) {
      const two = placeOf(places, other);
      const apart = Math.abs(one.x - two.x) >= STEP_WIDTH || Math.abs(one.y - two.y) >= STEP_HEIGHT;
      if (!apart) overlaps.push(`${name} and ${other}`);
    }
  }
  expect(overlaps).toEqual([]);
}

function expectLeftToRight(graph: Graph, places: Places) {
  const wrong = graph.connections.filter(
    ({ source, target }) => placeOf(places, target).x <= placeOf(places, source).x,
  );
  expect(wrong).toEqual([]);
}

/** 50 steps and 100 connections, with branches that join and no cycle. */
function largest(): Graph {
  const names = Array.from({ length: 50 }, (_, index) => `step-${String(index)}`);
  const pairs = [1, 2, 3].flatMap((distance) =>
    names.slice(distance).map((target, index): Pair => [names[index] ?? '', target]),
  );
  return graphOf(names, pairs.slice(0, 100));
}

describe('placeSteps', () => {
  it('has the size of a step', () => {
    expect([STEP_WIDTH, STEP_HEIGHT]).toEqual([240, 72]);
  });

  it('gives an empty map for a graph with nothing', () => {
    expect(placeSteps(graphOf([])).size).toBe(0);
  });

  it('places branches that join from left to right, one apart from the other', () => {
    const graph = graphOf(
      ['end', 'right', 'left', 'start'],
      [
        ['start', 'left'],
        ['start', 'right'],
        ['left', 'end'],
        ['right', 'end'],
        ['start', 'end'],
      ],
    );

    const places = placeSteps(graph);

    expectGoodPlaces(graph, places);
    expectLeftToRight(graph, places);
  });

  it('places steps with no connections', () => {
    const graph = graphOf(['a', 'b', 'c']);

    expectGoodPlaces(graph, placeSteps(graph));
  });

  it('gives the same places for the same graph', () => {
    const first = [...placeSteps(largest())];

    expect([...placeSteps(largest())]).toEqual(first);
  });

  it.each<[string, readonly Pair[]]>([
    [
      'a cycle',
      [
        ['a', 'b'],
        ['b', 'c'],
        ['c', 'a'],
      ],
    ],
    [
      'a step that goes to itself',
      [
        ['a', 'a'],
        ['a', 'b'],
      ],
    ],
  ])('is not broken by %s', (_case, pairs) => {
    const graph = graphOf(['a', 'b', 'c'], pairs);

    expectGoodPlaces(graph, placeSteps(graph));
  });

  it('is not broken by two connections between the same two steps', () => {
    const graph = graphOf(
      ['a', 'b'],
      [
        ['a', 'b'],
        ['a', 'b'],
      ],
    );

    const places = placeSteps(graph);

    expectGoodPlaces(graph, places);
    expectLeftToRight(graph, places);
  });

  it('places steps named as something of every object', () => {
    const graph = graphOf(
      ['constructor', 'toString', '__proto__'],
      [
        ['constructor', 'toString'],
        ['toString', '__proto__'],
      ],
    );

    const places = placeSteps(graph);

    expectGoodPlaces(graph, places);
    expectLeftToRight(graph, places);
  });

  it('places 50 steps and 100 connections in less than 100 ms', () => {
    const graph = largest();
    expect([graph.steps.length, graph.connections.length]).toEqual([50, 100]);

    // The best of some tries: the other tests of the machine are not what this measures.
    const times = Array.from({ length: 5 }, () => {
      const start = performance.now();
      placeSteps(graph);
      return performance.now() - start;
    });

    expect(Math.min(...times)).toBeLessThan(100);
    const places = placeSteps(graph);
    expectGoodPlaces(graph, places);
    expectLeftToRight(graph, places);
  });
});
