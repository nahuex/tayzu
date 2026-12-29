/**
 * The graph of the version that a run uses, for who can see the run (008 design D6). It has what
 * people read: never the configuration of a step, its address or a condition.
 */
import { z } from 'zod';

export interface RunGraph {
  /** In the order of the definition. */
  readonly steps: {
    readonly node: string;
    readonly title: string | null;
    readonly type: string;
  }[];
  readonly connections: {
    readonly source: string;
    readonly target: string;
    /** Which way of a condition or of an approval. */
    readonly outlet: string | null;
    readonly outletTitle: string | null;
    readonly fallback: boolean;
  }[];
}

const namedSchema = z.object({
  identifier: z.string(),
  title: z.string().optional(),
  label: z.string().optional(),
});

const definitionSchema = z.object({
  nodes: z.array(
    z.object({
      identifier: z.string(),
      title: z.string().optional(),
      config: z.object({
        type: z.string(),
        outlets: z.array(namedSchema).default([]),
        userInputs: z.object({ buttons: z.array(namedSchema).default([]) }).optional(),
      }),
    }),
  ),
  connections: z
    .array(
      z.object({
        sourceIdentifier: z.string(),
        targetIdentifier: z.string(),
        sourceOutletIdentifier: z.string().optional(),
        fallback: z.boolean().default(false),
      }),
    )
    .default([]),
});

/**
 * Of a stored definition, which was checked when it was saved: this reads its shape and no
 * expression, which is what takes long. Only what `trigger` leads to: who can see a run may not
 * know the other triggers. Null for one that this version cannot read.
 */
export function graphOf(definition: unknown, trigger: string): RunGraph | null {
  const { data } = definitionSchema.safeParse(definition);
  if (data === undefined) return null;
  const { nodes, connections } = data;
  const configs = new Map(nodes.map(({ identifier, config }) => [identifier, config]));
  if (!configs.has(trigger)) return null;
  const reached = new Set([trigger]);
  // A set gives also what is added while it is read.
  for (const node of reached) {
    for (const { sourceIdentifier, targetIdentifier } of connections) {
      if (sourceIdentifier === node) reached.add(targetIdentifier);
    }
  }

  function titleOf(source: string, outlet: string): string | null {
    const { outlets = [], userInputs } = configs.get(source) ?? {};
    const find = (items: readonly z.infer<typeof namedSchema>[] = []) =>
      items.find(({ identifier }) => identifier === outlet);
    return find(outlets)?.title ?? find(userInputs?.buttons)?.label ?? null;
  }

  return {
    steps: nodes
      .filter(({ identifier }) => reached.has(identifier))
      .map(({ identifier, title = null, config: { type } }) => ({ node: identifier, title, type })),
    connections: connections
      .filter(({ sourceIdentifier }) => reached.has(sourceIdentifier))
      .map((connection) => {
        const { sourceIdentifier: source, targetIdentifier: target, fallback } = connection;
        const outlet = connection.sourceOutletIdentifier ?? null;
        return {
          source,
          target,
          outlet,
          outletTitle: outlet === null ? null : titleOf(source, outlet),
          fallback,
        };
      }),
  };
}
