/**
 * How a spec sees what a workflow sent, and answers for its receiver (006 task 12.1). `e2e.sh up`
 * starts `scripts/ci/e2e-receiver.ts`: a receiver of webhooks behind TLS, which answers `202` to
 * every request, and on another port of 127.0.0.1 the operations of this file. Only the
 * workflows worker reaches it as `https://receiver.example.com`. Its addresses are in a file of the
 * run's state directory.
 *
 * This module has no dependency on Playwright, so the script can import its types.
 */
import { readFileSync } from 'node:fs';
import { dirname, join } from 'node:path';

import { seedFilePath } from './seed-file.js';

export const RECEIVER_STATE_FILE = 'receiver.json';

/** The host that a definition names. */
export const RECEIVER_HOST = 'receiver.example.com';

/** The content of `$E2E_STATE_DIR/receiver.json`. */
export interface ReceiverState {
  /** The port of 127.0.0.1 of the receiver, behind TLS. */
  readonly port: number;
  /** `http://127.0.0.1:<port>`. */
  readonly controlUrl: string;
}

export interface ReceivedRequest {
  readonly method: string;
  /** With its query. */
  readonly path: string;
  /** Their names are in lower case. */
  readonly headers: Readonly<Record<string, string>>;
  /** As it arrived: the signature is over it. */
  readonly body: string;
}

/** The report of a job, as its receiver sends it to the address and with the token that it got. */
export interface JobReport {
  readonly url: string;
  readonly token: string;
  readonly report: unknown;
}

/** The dates of the rules of one entity, as if they had started `days` before (057 task 6.1). */
export interface PastDays {
  readonly tenantId: string;
  readonly entity: string;
  readonly days: number;
}

export function readReceiverState(): ReceiverState {
  const path = join(dirname(seedFilePath()), RECEIVER_STATE_FILE);
  return JSON.parse(readFileSync(path, 'utf8')) as ReceiverState;
}

async function control(path: string, body: unknown): Promise<unknown> {
  const answer = await fetch(`${readReceiverState().controlUrl}${path}`, {
    method: 'POST',
    headers: { 'content-type': 'application/json' },
    body: JSON.stringify(body),
  });
  if (!answer.ok) throw new Error(`The receiver answered ${String(answer.status)}: ${path}`);
  return answer.json();
}

/** What arrived at `path`, the oldest first. Each spec uses a path that no other one has. */
export async function receivedAt(path: string): Promise<readonly ReceivedRequest[]> {
  return (await control('/received', { path })) as readonly ReceivedRequest[];
}

/** A deadline has at least one day, so the time of its dates is moved. Gives how many there were. */
export async function letDaysPass(past: PastDays): Promise<number> {
  return ((await control('/past-days', past)) as { readonly moved: number }).moved;
}

/** Sends a report to the API, and gives the status of its answer. */
export async function sendReport(report: JobReport): Promise<number> {
  return ((await control('/report', report)) as { readonly status: number }).status;
}
