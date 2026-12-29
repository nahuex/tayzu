/**
 * The worker of a process with everything real (006 tasks 10.1 to 10.3): `createWorkflowProcess` over
 * the private database of the triggers, the services of the API, and a receiver of the webhooks.
 */
import { createJqRunner } from '@tayzu/expressions';

import { parseWorkflowApiKeys, parseWorkflowWorkerKeys } from '../../config.js';
import {
  graph,
  link,
  trigger,
  webhook,
  type Json,
} from '../../definition/__fixtures__/definition.js';
import { entity, type RunSeed } from '../../engine/__fixtures__/engine-world.js';
import { PUBLIC_ADDRESS, startReceiver } from '../../nodes/__fixtures__/receiver.js';
import { createSendRequest, type SendRequest } from '../../nodes/send-request.js';
import { callbackKeyText, vaultPair } from '../../secrets/__fixtures__/keys.js';
import { createWorkflowSecretService } from '../../service/workflow-secrets.js';
import { createFormRunners } from '../../service/form-runners.js';
import { createWorkflowService } from '../../service/workflows.js';
import { openTriggerWorld } from '../../triggers/__fixtures__/trigger-world.js';
import { createWorkflowProcess } from '../create.js';

type ProcessOptions = Parameters<typeof createWorkflowProcess>[0];

const NEVER_MS = 3_600_000;
/** It looks for runs all the time. The other loops only have the turn of the start. */
const INTERVALS = {
  lookMs: 40,
  diedMs: NEVER_MS,
  eventsMs: NEVER_MS,
  schedulesMs: NEVER_MS,
  cleanMs: NEVER_MS,
};

/** `form` leads to `hook`, and `hook` to `write`, which writes a service. */
export function hookThenWrite(config: Json = {}, mapping: Json = { identifier: 'api' }): Json {
  return graph(
    [trigger('form'), webhook('hook', config), entity('write', { mapping })],
    [link('form', 'hook'), link('hook', 'write')],
  );
}

export async function openProcessWorld() {
  const [world, receiver] = await Promise.all([openTriggerWorld(), startReceiver()]);
  const { db, authz, blueprints, entities } = world;
  const { publicKey, privateKey } = vaultPair();
  const callbackKey = callbackKeyText();
  const keys = parseWorkflowWorkerKeys({
    WORKFLOW_SECRETS_PRIVATE_KEY: privateKey,
    WORKFLOW_CALLBACK_KEY: callbackKey,
  });
  const apiKeys = parseWorkflowApiKeys({
    WORKFLOW_SECRETS_PUBLIC_KEY: publicKey,
    WORKFLOW_CALLBACK_KEY: callbackKey,
  });
  const jq = createJqRunner();
  const stops: (() => Promise<void>)[] = [];

  /** To the receiver, as if its name resolved to `address`. */
  const sendsTo = (address: string): SendRequest =>
    createSendRequest({
      lookup: () => Promise.resolve([{ address, family: 4 }]),
      connection: () => receiver.connection,
    });

  return {
    ...world,
    receiver,
    sendsTo,
    workflows: createWorkflowService({
      pool: db.app,
      authz,
      blueprints,
      jq,
      forms: createFormRunners(),
    }),
    secrets: createWorkflowSecretService({
      pool: db.app,
      authz,
      secretsKey: apiKeys?.secrets ?? null,
    }),

    /** A process that is started now. `stopAll` stops it too. */
    async start({ intervals, ...own }: Partial<ProcessOptions> = {}) {
      const worker = createWorkflowProcess({
        appPool: db.app,
        workflowsPool: db.workers[0],
        entities,
        keys,
        callbackUrl: 'https://api.example.com/v1/workflow-callbacks',
        send: sendsTo(PUBLIC_ADDRESS),
        ...own,
        intervals: { ...INTERVALS, ...intervals },
      });
      const stop = (): Promise<void> => worker.stop();
      stops.push(stop);
      await worker.start();
      return { stop };
    },

    /** A queued run of a new workflow, of a new organization unless one is given. */
    async queued(
      definition: Json,
      { tenantId, ...seed }: Partial<RunSeed> & { tenantId?: string } = {},
    ) {
      const target = await db.workflow({
        tenantId: tenantId ?? (await world.tenant()),
        definition,
      });
      return { ...target, runId: await db.run(target, { createdAt: new Date(), ...seed }) };
    },

    async stopAll(): Promise<void> {
      await Promise.all(stops.splice(0).map((stop) => stop()));
    },

    async close(): Promise<void> {
      await jq.close();
      await Promise.all([world.close(), receiver.close()]);
    },
  };
}

export type ProcessWorld = Awaited<ReturnType<typeof openProcessWorld>>;
