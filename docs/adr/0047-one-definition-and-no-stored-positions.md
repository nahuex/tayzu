# ADR-0047: One definition with two views, and no stored positions

- **Status**: Accepted
- **Date**: 2026-12-28
- **Change**: [`008-workflow-canvas`](../../openspec/changes/archive/2026-12-29-008-workflow-canvas/design.md)
  (design D1, D2, D4, D6, D7)

## Context

A workflow is a JSON document. To write it by hand asks for a reference at the side, and it
is hard to see in it what happens after what. People asked for a drawing that can be edited,
and to see on it how a run went.

A drawing with a format of its own soon says something different from the document. And a
drawing that is only for the mouse leaves people out.

## Decision

1. **The JSON definition is the only thing that is edited and saved.** The steps and the JSON
   are two tabs over the same text. Each action on a step is a small change of that text: what
   the page does not know stays as it was. There is no new operation and no new permission.
2. **Tayzu places the steps, and no position is stored.** They are calculated each time, from
   left to right.
3. **The list does everything, and the drawing is for the mouse.** Adding, opening, connecting
   and deleting are in a list and a panel with ordinary controls. The drawing is hidden from
   screen readers, takes no focus, and is not there on a phone.
4. **A run gives the shape of its own version**: the identifier, title and type of each step,
   and its connections, only of what its trigger leads to. Never the configuration.
5. **React Flow draws and dagre places**, both MIT, in a chunk that only these pages load.

## Alternatives considered

- **Positions in the definition.** Rejected: moving a box would make a new version of a
  workflow that does the same, and a definition that comes from the API has none.
- **A format of its own for the drawing.** Rejected: two sources of truth.
- **An accessible drawing, with focus on each box and line.** Rejected: a graph that is read
  box by box says less than a list in the order of the run, and there would be two ways to
  test.
- **`elkjs` to place them.** Rejected: its licenses are EPL or GPL.
- **To test a draft with invented results, now.** Left for `058-workflow-test-runs`: it is a
  run of something that nobody published, with its own permissions and its own life.

## Consequences

- Nobody can put a box where they want it.
- **The title of a step is seen by everybody who can see a run**, also of the steps that did
  not start. Before, only administrators saw those.
- The parts of a step with a shape of their own are still JSON, in a field of their panel.
- The page has two libraries more, with a limit of 120 kB that `check:bundle` measures.
