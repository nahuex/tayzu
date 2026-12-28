/** Asks people, and waits for their answer or its time (055 design D1). They answer in the API. */
import type { Asks, InputConfig } from '../definition/nodes.js';
import { renderText } from '../definition/template.js';
import { expressionsIn } from '../definition/values.js';
import { type NodeExecutor, NodeFailure } from '../engine/node-executor.js';
import { assertOutput, valuesOf } from '../engine/node-output.js';

const MINUTE_MS = 60_000;
const DESCRIPTION_BYTES = 4 * 1024;

/** What the answer that decides stores for the worker. It is the output of the node. */
export interface InputReport {
  readonly selectedOutlet: { readonly identifier: string };
  /** The oldest first. */
  readonly responses: readonly {
    readonly buttonIdentifier: string;
    readonly inputs: unknown;
    readonly submitterInfo: {
      readonly type: string;
      readonly id: string;
      readonly respondedAt: string;
    };
  }[];
}

export function createInputExecutor({
  now = () => new Date(),
}: { readonly now?: () => Date } = {}): NodeExecutor<InputConfig> {
  return {
    // Nobody saw what the other worker did not save.
    repeatable: true,

    async start({ config }, { evaluate }) {
      const codes = expressionsIn({ type: 'template', template: config.description });
      const description = renderText(config.description, valuesOf(await evaluate(codes)));
      if (Buffer.byteLength(description) > DESCRIPTION_BYTES) {
        throw new NodeFailure('output_too_large');
      }
      assertOutput(description, 0);
      const { userInputs, outlets, responders, allowLauncher, timeoutMinutes } = config;
      const { buttons, ...form } = userInputs;
      const asks: Asks = {
        description,
        userInputs: form,
        buttons,
        outlets,
        responders,
        allowLauncher,
      };
      const deadline = new Date(now().getTime() + timeoutMinutes * MINUTE_MS);
      return { state: 'waiting', deadline, asks };
    },

    resume(_node, _context, { report }) {
      if (report === undefined) return Promise.resolve({ state: 'failed', reason: 'timeout' });
      const outlet = (report as InputReport).selectedOutlet.identifier;
      return Promise.resolve({ state: 'succeeded', output: report, outlet });
    },
  };
}

export const inputExecutor = createInputExecutor();
