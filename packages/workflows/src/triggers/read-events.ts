/**
 * Starts the runs of the changes of one tenant (006 design D5). The runs and the cursor are saved in
 * one transaction, so each change starts a workflow once.
 */
import { randomUUID } from 'node:crypto';
import { isDeepStrictEqual } from 'node:util';

import { withTenantTransaction } from '@tayzu/db';
import { ExpressionError, type JqRunner } from '@tayzu/expressions';

import type { EventTriggerConfig, WorkflowNode } from '../definition/nodes.js';
import { definitionsOf } from '../definition/parse.js';
import { evaluateExpressions, OutputTooLargeError } from '../definition/template.js';
import { lockTenantWorkflows, type Pool } from '../persistence/database.js';
import {
  type ActorRef,
  countRoom,
  insertRun,
  MAX_CHAIN,
  type NewRun,
} from '../persistence/runs-repository.js';
import {
  type CatalogEventRow,
  type EventTriggerRow,
  moveCursor,
  saveNotes,
  selectDefinitions,
  selectEventProgress,
  selectEvents,
  selectEventTriggers,
  type Seq,
  type TriggerProblem,
} from '../persistence/triggers-repository.js';
import { type EntityEvent, isOfType, toEntityEvent } from './entity-event.js';

const EVENTS_AT_ONCE = 50;
const MAX_AGE_MS = 24 * 3_600_000;
/** Of the conditions of one trigger for one change. */
const CONDITION_MS = 1_000;
/**
 * Of those of all the triggers for one change. Without it, one tenant with many slow conditions
 * would hold back the changes of every other one.
 */
const CHANGE_MS = 10_000;
/** After this long, the rest is for the next turn of the tenant. */
const TURN_MS = 5_000;
/** They only say yes or no. */
const CONDITION_BYTES = 64 * 1024;

export interface ReadEventsOptions {
  /** As `tayzu_app`. */
  readonly pool: Pool;
  /** One for each turn, only when there is a condition: two tenants never share its memory. */
  readonly jqFactory: (tenantId: string) => JqRunner;
  readonly now?: () => Date;
  /** How long the conditions for one change have, together. */
  readonly changeMs?: number;
}

export interface ReadEventsResult {
  /** `full`: they wait until there is room. `idle`: there was nothing to read, or another worker did it. */
  readonly outcome: 'read' | 'full' | 'idle';
  readonly started: number;
  /** The changes that were too old, counted once for each trigger. */
  readonly skipped: number;
  /** The runs that did not start because of those before them. */
  readonly tooLong: number;
}

interface Trigger extends EventTriggerRow {
  readonly config: EventTriggerConfig;
}

const NOTHING = { started: 0, skipped: 0, tooLong: 0 } as const;

const isAfter = (a: Seq, b: Seq) => BigInt(a) > BigInt(b);

/** What a turn found, before it is saved. */
class Findings {
  readonly runs: NewRun[] = [];
  readonly #notes = new Map<string, { problem?: TriggerProblem; skipped: number }>();

  get notes() {
    return [...this.#notes];
  }

  #noteOf(workflowId: string) {
    const note = this.#notes.get(workflowId) ?? { skipped: 0 };
    this.#notes.set(workflowId, note);
    return note;
  }

  skip({ workflowId }: Trigger): void {
    this.#noteOf(workflowId).skipped += 1;
  }

  fail({ workflowId, identifier }: Trigger, reason: TriggerProblem['reason'], at: Date): void {
    this.#noteOf(workflowId).problem = { trigger: identifier, reason, at: at.toISOString() };
  }

  start({ workflowId, version, identifier }: Trigger, row: CatalogEventRow, output: unknown): void {
    const chain = Math.max(0, ...row.causes.map((cause) => cause.chain));
    this.runs.push({
      id: randomUUID(),
      workflowId,
      version,
      trigger: identifier,
      triggerType: 'event',
      triggerOutput: output,
      eventSeq: row.seq,
      chain,
      causedBy: causedBy(row),
      causeUnknown: row.causes.some((cause) => cause.causeUnknown),
      ...(chain >= MAX_CHAIN && { failure: 'chain_too_long' }),
    });
  }
}

/** Nobody did what only time did. Without knowing one of them, nobody knows who it was (D3). */
const TIME: ActorRef = { type: 'system', id: 'rule-results' };

function causedBy(row: CatalogEventRow): readonly ActorRef[] | null {
  if (row.kind === 'rule_result' && row.snapshot.moreCauses === true) return null;
  if (row.causes.length === 0) return [TIME];
  const actors = new Map<string, ActorRef>();
  for (const { causedBy: own } of row.causes) {
    if (own === null) return null;
    for (const actor of own) actors.set(`${actor.type}:${actor.id}`, actor);
  }
  return [...actors.values()];
}

export async function readEvents(
  tenantId: string,
  { pool, jqFactory, now = () => new Date(), changeMs = CHANGE_MS }: ReadEventsOptions,
): Promise<ReadEventsResult> {
  const found = await withTenantTransaction(pool, { tenantId }, async (client) => {
    const rows = await selectEventTriggers(client, tenantId);
    const { cursor, last } = await selectEventProgress(client, tenantId);
    const [first] = rows.map(({ afterSeq }) => afterSeq).sort((a, b) => (isAfter(a, b) ? 1 : -1));
    if (first === undefined) return undefined;
    // The changes from before every trigger are of nobody.
    const after = cursor !== null && isAfter(cursor, first) ? cursor : first;
    const events = await selectEvents(client, tenantId, {
      blueprints: [...new Set(rows.map(({ blueprint }) => blueprint))],
      after,
      until: last,
      limit: EVENTS_AT_ONCE,
    });
    const ids = [...new Set(rows.map(({ workflowId }) => workflowId))];
    const definitions =
      events.length === 0 ? new Map() : await selectDefinitions(client, tenantId, ids);
    const room = await countRoom(client, tenantId);
    return { rows, cursor, last, after, events, definitions, room };
  });
  if (found === undefined) return { outcome: 'idle', ...NOTHING };

  const { rows, cursor, last, events, room } = found;
  const triggers = await withConfigs(rows, found.definitions);
  const findings = new Findings();
  const conditions = new Conditions(() => jqFactory(tenantId), findings, changeMs);
  const oldest = new Date(now().getTime() - MAX_AGE_MS);
  let position: Seq | null = null;
  let isFull = false;
  try {
    for (const row of events) {
      const event = toEntityEvent(row);
      const candidates = triggers.filter(
        ({ blueprint, afterSeq, config }) =>
          blueprint === row.blueprint &&
          isAfter(row.seq, afterSeq) &&
          isOfType(event, config.event.type),
      );
      if (row.occurredAt < oldest) {
        // Also with a full queue: they need no room.
        for (const trigger of candidates) findings.skip(trigger);
      } else {
        if (findings.runs.length + candidates.length > room && candidates.length > 0) {
          isFull = findings.runs.length === 0;
          break;
        }
        conditions.startChange();
        for (const trigger of candidates) {
          if (await conditions.areMet(trigger, event, row.occurredAt)) {
            findings.start(trigger, row, event);
          }
        }
      }
      position = row.seq;
      if (conditions.isOutOfTime()) break;
    }
  } finally {
    await conditions.close();
  }

  const readAll = events.length < EVENTS_AT_ONCE && position === (events.at(-1)?.seq ?? null);
  const to = readAll ? last : position;
  if (to === null || to === cursor) return { outcome: isFull ? 'full' : 'idle', ...NOTHING };

  const isSaved = await withTenantTransaction(pool, { tenantId }, async (client) => {
    await lockTenantWorkflows(client, tenantId);
    // A workflow that was saved meanwhile: the next turn reads the same changes with its new version.
    if (!isDeepStrictEqual(await selectEventTriggers(client, tenantId), rows)) return false;
    if (!(await moveCursor(client, tenantId, { from: cursor, to }))) return false;
    for (const run of findings.runs) await insertRun(client, tenantId, run);
    for (const [workflowId, notes] of findings.notes) {
      await saveNotes(client, tenantId, workflowId, notes);
    }
    return true;
  });
  // Something changed, so there is something to do.
  if (!isSaved) return { outcome: 'read', ...NOTHING };
  const tooLong = findings.runs.filter(({ failure }) => failure !== undefined).length;
  return {
    // The first turn of a tenant can only store where it is.
    outcome: isAfter(to, found.after) ? 'read' : 'idle',
    started: findings.runs.length - tooLong,
    skipped: findings.notes.reduce((sum, [, { skipped }]) => sum + skipped, 0),
    tooLong,
  };
}

async function withConfigs(
  rows: readonly EventTriggerRow[],
  definitions: ReadonlyMap<string, unknown>,
): Promise<readonly Trigger[]> {
  const parsed = new Map<string, readonly WorkflowNode[]>();
  const stored = [...definitions].map(([id, definition]) => ({ id, definition }));
  for await (const [{ id }, { nodes }] of definitionsOf(stored)) parsed.set(id, nodes);
  return rows.flatMap((row) => {
    const config = parsed
      .get(row.workflowId)
      ?.find(({ identifier }) => identifier === row.identifier)?.config;
    return config?.type === 'EVENT_TRIGGER' ? [{ ...row, config }] : [];
  });
}

class Conditions {
  readonly #broken = new Set<Trigger>();
  readonly #startedAt = performance.now();
  #jq: JqRunner | undefined;
  /** For the current change. */
  #leftMs = 0;

  constructor(
    private readonly jqFactory: () => JqRunner,
    private readonly findings: Findings,
    private readonly changeMs: number,
  ) {}

  startChange(): void {
    this.#leftMs = this.changeMs;
  }

  /** One that fails counts as not met. */
  async areMet(trigger: Trigger, event: EntityEvent, at: Date): Promise<boolean> {
    const { condition } = trigger.config;
    if (condition === undefined || condition.expressions.length === 0) return true;
    // It took all its time for another change: it would do the same for each one.
    if (this.#broken.has(trigger)) return false;
    if (this.#leftMs <= 0) {
      this.findings.fail(trigger, 'condition_timeout', at);
      return false;
    }
    const { combinator, expressions } = condition;
    this.#jq ??= this.jqFactory();
    // Not while it waits for the evaluations of others.
    let startedAt: number | undefined;
    try {
      const codes = expressions.map(({ code }) => code);
      const results = await evaluateExpressions(codes, event, this.#jq, {
        timeoutMs: Math.ceil(Math.min(CONDITION_MS, this.#leftMs)),
        maxBytes: CONDITION_BYTES,
        onStart: () => {
          startedAt = performance.now();
        },
      });
      const values = codes.map((code) => results.get(code));
      if (values.some((value) => value?.ok !== true)) {
        this.findings.fail(trigger, 'condition_failed', at);
        return false;
      }
      const isTrue = (value: (typeof values)[number]) => value?.ok === true && value.value === true;
      return combinator === 'and' ? values.every(isTrue) : values.some(isTrue);
    } catch (error: unknown) {
      const isTimeout = error instanceof ExpressionError && error.code === 'timeout';
      if (!(error instanceof ExpressionError || error instanceof OutputTooLargeError)) throw error;
      if (isTimeout) this.#broken.add(trigger);
      this.findings.fail(trigger, isTimeout ? 'condition_timeout' : 'condition_failed', at);
      return false;
    } finally {
      if (startedAt !== undefined) this.#leftMs -= performance.now() - startedAt;
    }
  }

  isOutOfTime(): boolean {
    return performance.now() - this.#startedAt > TURN_MS;
  }

  async close(): Promise<void> {
    await this.#jq?.close();
  }
}
