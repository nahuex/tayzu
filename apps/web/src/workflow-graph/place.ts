/** Where each step goes (008 design D2). Nobody stores it: the same graph gives the same places. */
import { Graph as Layers, layout } from '@dagrejs/dagre';

import type { Graph } from './graph.js';

export const STEP_WIDTH = 208;
export const STEP_HEIGHT = 64;

/** What it needs of a graph, so that the one of a run is good too. */
export type Placeable = {
  readonly steps: readonly Pick<Graph['steps'][number], 'identifier'>[];
  readonly connections: readonly Pick<Graph['connections'][number], 'source' | 'target'>[];
};

export interface Place {
  readonly x: number;
  readonly y: number;
}

/** The top left corner of each one. */
export function placeSteps({ steps, connections }: Placeable): ReadonlyMap<string, Place> {
  const layers = new Layers();
  layers.setGraph({ rankdir: 'LR', nodesep: 32, ranksep: 72 });
  layers.setDefaultEdgeLabel(() => ({}));
  for (const { identifier } of steps) {
    layers.setNode(identifier, { width: STEP_WIDTH, height: STEP_HEIGHT });
  }
  for (const { source, target } of connections) layers.setEdge(source, target);
  layout(layers);
  return new Map(
    steps.map(({ identifier }) => {
      const { x, y } = layers.node(identifier) as Place;
      return [identifier, { x: x - STEP_WIDTH / 2, y: y - STEP_HEIGHT / 2 }];
    }),
  );
}
