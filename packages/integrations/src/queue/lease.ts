/** Keeps a lease while its work goes on (004 design D7). */

/** The rest is a margin: another worker must not start while this one still writes. */
const EXPIRES_AT = 0.9;
/** Three renewals can fail before it expires. */
const RENEWS_AT = 0.25;

export interface LeaseKeeperOptions {
  readonly leaseMs: number;
  /** False when the worker must stop. */
  readonly renew: () => Promise<boolean>;
  readonly signal: AbortSignal;
}

export interface Lease {
  /** Ends when the lease is lost, and with the signal of the caller. */
  readonly signal: AbortSignal;
  /** Asks the database now. False when the work must stop. */
  readonly check: () => Promise<boolean>;
  /** `refused` by the database, or `expired` because it did not answer in time. */
  readonly lost: () => 'refused' | 'expired' | undefined;
}

export async function withLease<Result>(
  { leaseMs, renew, signal }: LeaseKeeperOptions,
  work: (lease: Lease) => Promise<Result>,
): Promise<Result> {
  const controller = new AbortController();
  const state: { lost?: 'refused' | 'expired'; finished: boolean } = { finished: false };
  let expiry: NodeJS.Timeout | undefined;
  let nextRenewal: NodeJS.Timeout | undefined;
  let renewal: Promise<void> = Promise.resolve();

  const lost = (): 'refused' | 'expired' | undefined => state.lost;
  const lose = (why: 'refused' | 'expired'): void => {
    state.lost ??= why;
    controller.abort();
  };
  const onAbort = (): void => {
    controller.abort();
  };
  const expireAfter = (ms: number): void => {
    clearTimeout(expiry);
    if (!state.finished) expiry = setTimeout(lose, ms, 'expired');
  };

  async function check(): Promise<boolean> {
    if (lost() !== undefined) return false;
    // Before it asks, so that a slow answer never makes the lease look longer than it is.
    const askedAt = performance.now();
    if (await renew()) expireAfter(leaseMs * EXPIRES_AT - (performance.now() - askedAt));
    else lose('refused');
    return lost() === undefined;
  }

  const renewLater = (): void => {
    if (state.finished || lost() !== undefined) return;
    nextRenewal = setTimeout(() => {
      // A failure is not the end: it tries again, until the lease expires.
      renewal = check().then(renewLater, renewLater);
    }, leaseMs * RENEWS_AT);
  };

  signal.addEventListener('abort', onAbort, { once: true });
  if (signal.aborted) onAbort();
  expireAfter(leaseMs * EXPIRES_AT);
  renewLater();
  try {
    return await work({ signal: controller.signal, check, lost });
  } finally {
    state.finished = true;
    clearTimeout(expiry);
    clearTimeout(nextRenewal);
    signal.removeEventListener('abort', onAbort);
    await renewal;
  }
}
