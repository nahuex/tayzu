/**
 * Process entry point of the integrations worker (004 design D1), of the same image as the API. It
 * takes work as `tayzu_integrations`, writes as `tayzu_app`, and serves only its health.
 */
import { realpathSync } from 'node:fs';
import { fileURLToPath } from 'node:url';

import type { WorkerHost } from './integrations-worker-host.js';
import { startTelemetry } from './telemetry.js';

type Env = Readonly<Record<string, string | undefined>>;

/** Container Apps ends a container 30 seconds after `SIGTERM`. */
const STOP_MS = 25_000;

export interface StartOptions {
  /** The time that a signal gives it to stop, before the process exits with 1. */
  readonly stopMs?: number;
}

export type RunningWorker = Pick<WorkerHost, 'port' | 'close'>;

export async function start(
  env: Env,
  { stopMs = STOP_MS }: StartOptions = {},
): Promise<RunningWorker> {
  const telemetry = startTelemetry(env);
  let host: WorkerHost;
  try {
    // Imported after the SDK starts: an instrument that exists before it never exports anything.
    const { openWorker } = await import('./integrations-worker-host.js');
    host = await openWorker(env);
  } catch (error: unknown) {
    await telemetry?.shutdown();
    throw error;
  }

  let closing: Promise<void> | undefined;
  const close = (): Promise<void> => {
    closing ??= (async () => {
      process.off('SIGTERM', onSignal);
      process.off('SIGINT', onSignal);
      await host.close();
      await telemetry?.shutdown();
    })();
    return closing;
  };
  const onSignal = (): void => {
    // It does not keep the process alive, so it only runs when something else does.
    setTimeout(() => {
      process.stderr.write('integrations worker: it did not stop in time\n');
      process.exit(1);
    }, stopMs).unref();
    close().catch(() => {
      process.stderr.write('integrations worker: it did not stop well\n');
      process.exitCode = 1;
    });
  };

  // Before it takes any work, so that a signal always gives it back.
  process.on('SIGTERM', onSignal);
  process.on('SIGINT', onSignal);
  try {
    await host.start();
  } catch (error: unknown) {
    await close();
    throw error;
  }
  return { port: host.port, close };
}

function isEntryPoint(): boolean {
  const entry = process.argv[1];
  if (entry === undefined) return false;
  try {
    return realpathSync(entry) === realpathSync(fileURLToPath(import.meta.url));
  } catch {
    return false;
  }
}

if (isEntryPoint()) {
  start(process.env).catch((error: unknown) => {
    // Only the message: never the stack or the environment.
    process.stderr.write(
      `integrations worker: startup failed: ${error instanceof Error ? error.message : 'unknown error'}\n`,
    );
    process.exitCode = 1;
  });
}
