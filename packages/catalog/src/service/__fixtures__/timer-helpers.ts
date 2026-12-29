/**
 * What `../entity-timers.int.test.ts` and `../timers.int.test.ts` share (060 design D1, D2, D9): a
 * tenant whose services have timers, and what is stored of them.
 */
import { randomUUID } from 'node:crypto';

import { runMigrations } from '@tayzu/db';
import type { PoolClient } from 'pg';

import type { CatalogContext } from '../../domain/context.js';
import { createBlueprintService } from '../blueprints.js';
import { createEntityService, type UpsertEntityInput } from '../entities.js';
import { authz } from './authz-test-helpers.js';
import { connect, connectAsOwner, databaseUrl, endQuietly } from './blueprint-test-helpers.js';
import { callerOf } from './entities-query-helpers.js';

type Json = Record<string, unknown>;

export const SECOND = 1000;
export const MINUTE = 60 * SECOND;
export const HOUR = 60 * MINUTE;
export const DAY = 24 * HOUR;

/** A date from now. The services write with the clock of the machine. */
export const fromNow = (milliseconds: number): Date => new Date(Date.now() + milliseconds);

/** The same instant, as somebody two hours to the east writes it. */
export const inTheEast = (date: Date): string =>
  new Date(date.getTime() + 2 * HOUR).toISOString().replace('Z', '+02:00');

const title = { en: 'Title' };
const text = { type: 'string', title };
export const TIMER = { ...text, format: 'timer' };
/** The properties of `service`. */
export const PROPERTIES: Json = {
  trial: TIMER,
  access: TIMER,
  note: text,
  releasedAt: { ...text, format: 'date-time' },
};

export interface TimerRow {
  readonly entity: string;
  readonly property: string;
  readonly ends_at: Date | null;
  readonly set_seq: string;
}

export type EventRow = {
  readonly seq: string;
  readonly occurred_at: Date;
  readonly action: string;
  readonly resource_kind: string;
  readonly blueprint_identifier: string;
  readonly resource_identifier: string;
  readonly actor_type: string;
  readonly actor_id: string;
  readonly on_behalf_of_type: string | null;
  readonly on_behalf_of_id: string | null;
  readonly version: number;
  readonly changed_fields: readonly string[];
  readonly snapshot: Json;
};

export async function openTimersWorld() {
  const app = connect(databaseUrl()).$client;
  const owner = connectAsOwner(databaseUrl()).$client;
  await runMigrations(owner);
  const blueprints = createBlueprintService({ pool: app, authz });
  const entities = createEntityService({ pool: app, authz });

  /** A new tenant with the blueprint `service`. */
  async function tenant() {
    const tenantId = `t${randomUUID().replaceAll('-', '')}`;
    const admin = callerOf(tenantId);
    const service = (properties: Json) => ({
      identifier: 'service',
      title,
      schema: { properties },
      statusSchema: { properties: { health: text } },
      relations: { dependsOn: { title, target: 'service', many: true } },
    });
    await blueprints.create(admin, service(PROPERTIES));

    async function events(entity?: string): Promise<EventRow[]> {
      const { rows } = await owner.query<EventRow>(
        `select * from catalog_change_event
          where tenant_id = $1 and resource_kind = 'entity'
            and ($2::text is null or resource_identifier = $2)
          order by seq`,
        [tenantId, entity ?? null],
      );
      return rows;
    }

    async function lastEvent(entity: string): Promise<EventRow> {
      const last = (await events(entity)).at(-1);
      if (last === undefined) throw new Error(`${entity} has no change`);
      return last;
    }

    /** Writes a service with these properties and no other. Gives the number of the last change. */
    async function put(
      entity: string,
      properties: Json,
      rest: Partial<UpsertEntityInput> = {},
      by: CatalogContext = admin,
    ): Promise<string> {
      await entities.upsert(by, {
        blueprint: 'service',
        identifier: entity,
        title: entity,
        mode: 'replace',
        spec: { properties },
        ...rest,
      });
      return (await lastEvent(entity)).seq;
    }

    return {
      tenantId,
      admin,
      events,
      lastEvent,
      put,
      setProperties: (properties: Json) => blueprints.update(admin, service(properties)),
      remove: (entity: string) =>
        entities.delete(admin, { blueprint: 'service', identifier: entity }),
      get: (entity: string) => entities.get(admin, { blueprint: 'service', identifier: entity }),
      writeStatus: async (entity: string, relations: Json = {}): Promise<void> => {
        const { generation } = await entities.get(admin, {
          blueprint: 'service',
          identifier: entity,
        });
        await entities.writeStatus(admin, {
          blueprint: 'service',
          identifier: entity,
          properties: { health: 'ok' },
          relations,
          observedGeneration: generation,
          source: 'github',
        });
      },
      /** The changes that say that a timer ended. */
      ended: async (): Promise<EventRow[]> =>
        (await events()).filter(({ action }) => action === 'timer_expired'),
      /** What is stored of the timers. */
      timers: async (): Promise<TimerRow[]> => {
        const { rows } = await owner.query<TimerRow>(
          `select e.identifier as entity, t.property, t.ends_at, t.set_seq
             from catalog_timer t
             join catalog_entity e on e.tenant_id = t.tenant_id and e.id = t.entity_id
            where t.tenant_id = $1 order by 1, 2`,
          [tenantId],
        );
        return rows;
      },
    };
  }

  /** `act` while another transaction is open. What that one did is saved at the end. */
  async function during(
    hold: (holder: PoolClient) => Promise<unknown>,
    act: (holder: PoolClient) => Promise<unknown>,
  ): Promise<void> {
    const holder = await owner.connect();
    try {
      await holder.query('begin');
      await hold(holder);
      await act(holder);
      await holder.query('commit');
    } catch (error: unknown) {
      await holder.query('rollback');
      throw error;
    } finally {
      holder.release();
    }
  }

  return {
    app,
    owner,
    entities,
    tenant,
    during,
    end: async (): Promise<void> => {
      await endQuietly(app);
      await endQuietly(owner);
    },
  };
}

export type TimersWorld = Awaited<ReturnType<typeof openTimersWorld>>;
export type TimersTenant = Awaited<ReturnType<TimersWorld['tenant']>>;
