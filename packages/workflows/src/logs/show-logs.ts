/**
 * Hides the secrets of what the receivers said, and only then lets it be seen (007 design D4). The
 * API stores it and cannot do this: only the worker opens a secret.
 */
import { withTenantTransaction } from '@tayzu/db';
import { createTurns } from '@tayzu/db/worker';

import { parseDefinition } from '../definition/parse.js';
import { secretsIn } from '../definition/values.js';
import { NodeFailure } from '../engine/node-executor.js';
import { type SecretReader, shapeOf } from '../nodes/webhook.js';
import type { Pool } from '../persistence/database.js';
import {
  type HiddenLogRow,
  saveLinks,
  selectHiddenLogs,
  selectTenantsWithHiddenLogs,
  showLog,
} from '../persistence/logs-repository.js';
import { maskLines, unmasked } from '../secrets/mask.js';
import { countLogLines, emitLogsDropped, observeLogs } from '../telemetry/instruments.js';
import { forEachTenant, type RoundOptions } from '../triggers/triggers.js';
import type { LogContent } from './lines.js';

/** The rows of one organization in its turn. */
const ROWS_AT_ONCE = 20;
/** The others wait for it. */
const TURN_MS = 5_000;

export interface ShowLogsOptions {
  /** As `tayzu_app`. */
  readonly pool: Pool;
  /** As `tayzu_workflows`: which organizations have some. */
  readonly workerPool: Pool;
  readonly secrets: Pick<SecretReader, 'open'>;
  readonly turnMs?: number;
}

/** True when there can be more. */
export type ShowLogs = (options: RoundOptions) => Promise<boolean>;

/** What can be seen of a row, or why nothing can. */
type Shown =
  | { readonly content: LogContent; readonly links: readonly string[] }
  | { readonly content: LogContent; readonly links: readonly []; readonly reason: string };

/** One for each process: it knows whose turn is next. */
export function createShowLogs({
  pool,
  workerPool,
  secrets,
  turnMs = TURN_MS,
}: ShowLogsOptions): ShowLogs {
  const turns = createTurns();

  async function hide(tenantId: string, row: HiddenLogRow): Promise<Shown> {
    const { lines, links = [] } = row.content;
    try {
      const values = await readSecrets(tenantId, row);
      const messages = maskLines(
        lines.map(({ message }) => message),
        values,
      );
      const masked = lines.map(({ level }, index) => ({ level, message: messages[index] ?? '' }));
      return {
        content: { source: 'receiver', lines: masked },
        links: unmasked(links, values),
      };
    } catch (error: unknown) {
      if (!(error instanceof NodeFailure)) throw error;
      const message = `Tayzu deleted ${String(lines.length)} lines of the receiver, because a secret of the step was deleted or changed and could not be hidden in them`;
      const content = { source: 'tayzu', lines: [{ level: 'WARN', message }] } as const;
      return { content, links: [], reason: error.reason };
    }
  }

  async function readSecrets(
    tenantId: string,
    { node, definition, since }: HiddenLogRow,
  ): Promise<readonly string[]> {
    const names = secretNamesOf(definition, node);
    return [...(await secrets.open(tenantId, names, since)).values()];
  }

  /** True when it left some, or there can be more. */
  async function showSome(tenantId: string): Promise<boolean> {
    const startedAt = performance.now();
    const inTenant = { tenantId };
    const rows = await withTenantTransaction(pool, inTenant, (client) =>
      selectHiddenLogs(client, tenantId, ROWS_AT_ONCE),
    );
    if (rows.length === 0) return false;
    let done = 0;
    await observeLogs(tenantId, async (tell) => {
      let outcome: 'shown' | 'dropped' = 'shown';
      for (const row of rows) {
        // Always one, or it would never go on.
        if (done > 0 && performance.now() - startedAt >= turnMs) break;
        done += 1;
        const shown = await hide(tenantId, row);
        const isMine = await withTenantTransaction(pool, inTenant, async (client) => {
          if (!(await showLog(client, tenantId, row, shown.content))) return false;
          await saveLinks(client, tenantId, row.nodeRunId, { received: shown.links });
          return true;
        });
        if (!isMine) continue;
        const count = row.content.lines.length;
        const isDropped = 'reason' in shown;
        countLogLines(isDropped ? 'dropped' : 'shown', count);
        if (!isDropped) continue;
        outcome = 'dropped';
        emitLogsDropped(tenantId, { reason: shown.reason, count });
      }
      tell(outcome);
    });
    return done < rows.length || rows.length === ROWS_AT_ONCE;
  }

  return async (options) => {
    let hasMore = false;
    const tenants = await selectTenantsWithHiddenLogs(workerPool, turns.past());
    await forEachTenant(tenants, options, async (tenantId) => {
      turns.took(tenantId);
      if (await showSome(tenantId)) hasMore = true;
    });
    return hasMore;
  };
}

/** One that this version of Tayzu does not accept says nothing of its secrets. */
function secretNamesOf(definition: unknown, node: string): readonly string[] {
  try {
    const { nodes } = parseDefinition(definition);
    const config = nodes.find(({ identifier }) => identifier === node)?.config;
    if (config?.type === 'WEBHOOK') return secretsIn(shapeOf(config));
  } catch {
    // The same as a step that is not there.
  }
  throw new NodeFailure('definition_invalid');
}
