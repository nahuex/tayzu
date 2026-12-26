/** The life of a process that only takes work: telemetry, signals and its end (004 design D1). */
import { realpathSync } from 'node:fs';
import { fileURLToPath } from 'node:url';

import { startTelemetry, type TelemetryOptions } from './telemetry.js';
import type { Env, WorkerHost } from './worker-host.js';

/** Container Apps ends a container 30 seconds after `SIGTERM`. */
const STOP_MS = 25_000;

export interface StartOptions {
  /** The time that a signal gives it to stop, before the process exits with 1. */
  readonly stopMs?: number;
}

export type RunningWorker = Pick<WorkerHost, 'port' | 'close'>;

export interface WorkerProcess {
  /** As its messages call it. */
  readonly name: string;
  /**
   * Imports what the worker is made of. It is called once the telemetry has started: an instrument
   * that exists before it never exports anything.
   */
  readonly load: () => Promise<{ readonly openWorker: (env: Env) => Promise<WorkerHost> }>;
  readonly telemetry?: TelemetryOptions;
}

export async function startWorker(
  env: Env,
  { name, load, telemetry: telemetryOptions }: WorkerProcess,
  { stopMs = STOP_MS }: StartOptions = {},
): Promise<RunningWorker> {
  const telemetry = startTelemetry(env, telemetryOptions);
  let host: WorkerHost;
  try {
    const { openWorker } = await load();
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
      process.stderr.write(`${name}: it did not stop in time\n`);
      process.exit(1);
    }, stopMs).unref();
    close().catch(() => {
      process.stderr.write(`${name}: it did not stop well\n`);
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

/** Whether the process was started with this module. */
export function isEntryPoint(moduleUrl: string): boolean {
  const entry = process.argv[1];
  if (entry === undefined) return false;
  try {
    return realpathSync(entry) === realpathSync(fileURLToPath(moduleUrl));
  } catch {
    return false;
  }
}

export function reportStartFailure({ name }: WorkerProcess, error: unknown): void {
  // Only the message: never the stack or the environment.
  const message = error instanceof Error ? error.message : 'unknown error';
  process.stderr.write(`${name}: startup failed: ${message}\n`);
  process.exitCode = 1;
}
