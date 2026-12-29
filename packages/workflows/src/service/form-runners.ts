/**
 * A runner of jq for each organization, so that the slow form of one never makes another wait
 * (010 design D1). A runner is a thread that stays loaded, so there are few and an idle one ends.
 */
import { createJqRunner, ExpressionError, type JqRunner } from '@tayzu/expressions';

export interface FormRunnersOptions {
  readonly max?: number;
  readonly idleMs?: number;
  readonly create?: (owner: string) => JqRunner;
}

export interface FormRunners {
  /** Rejects with `busy` when every runner is in use by other organizations. */
  use<Result>(tenantId: string, work: (jq: JqRunner) => Promise<Result>): Promise<Result>;
  close(): Promise<void>;
  readonly size: number;
}

interface Entry {
  readonly jq: JqRunner;
  uses: number;
  timer?: NodeJS.Timeout | undefined;
}

export function createFormRunners({
  max = 8,
  idleMs = 60_000,
  create = createJqRunner,
}: FormRunnersOptions = {}): FormRunners {
  /** The one that was used last is at the end. */
  const entries = new Map<string, Entry>();
  let isClosed = false;

  async function drop(tenantId: string, { jq, timer }: Entry): Promise<void> {
    clearTimeout(timer);
    entries.delete(tenantId);
    await jq.close();
  }

  /** The place is free at once. Its thread ends a moment later. */
  function makePlace(): void {
    if (entries.size < max) return;
    const idle = [...entries].find(([, { uses }]) => uses === 0);
    if (idle === undefined) throw new ExpressionError('busy');
    void drop(...idle);
  }

  function take(tenantId: string): Entry {
    const known = entries.get(tenantId);
    if (known === undefined) makePlace();
    const entry = known ?? { jq: create(tenantId), uses: 0 };
    clearTimeout(entry.timer);
    entry.uses += 1;
    entries.delete(tenantId);
    entries.set(tenantId, entry);
    return entry;
  }

  return {
    async use(tenantId, work) {
      if (isClosed) throw new ExpressionError('failed');
      const entry = take(tenantId);
      try {
        return await work(entry.jq);
      } finally {
        entry.uses -= 1;
        if (entry.uses === 0 && entries.get(tenantId) === entry) {
          entry.timer = setTimeout(() => void drop(tenantId, entry), idleMs);
          entry.timer.unref();
        }
      }
    },

    async close() {
      isClosed = true;
      await Promise.all([...entries].map(([tenantId, entry]) => drop(tenantId, entry)));
    },

    get size() {
      return entries.size;
    },
  };
}
