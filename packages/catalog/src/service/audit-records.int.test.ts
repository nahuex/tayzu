/**
 * Task 2.2 of 015-platform-admin-audit-log (design D1, D2, D3, Q8; spec `audit-log`, "Each change of
 * the configuration leaves a record"): what each operation of the catalog adds to `audit_event`,
 * against PostgreSQL and the real Cerbos with the repo's `policies/`.
 *
 * > - **A permission**: WHEN an administrator adds a team to the list of a blueprint THEN the log has
 * >   who, when, and the list before and after
 * > - **A change that fails**: WHEN a change is refused, or its transaction fails THEN there is no
 * >   record
 *
 * The writer alone is in `../persistence/audit-events.int.test.ts`.
 */
import { withTenantTransaction } from '@tayzu/db';
import type { Pool } from 'pg';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';

// Import order is load-bearing: the harness must register before any module
// that creates instruments at import time (see pipeline.int.test.ts).
import { registration, type TelemetryTestHarness } from './__fixtures__/registered-harness.js';
import { authz } from './__fixtures__/authz-test-helpers.js';
import { expectCatalogErrorCode, randomTenantId } from './__fixtures__/blueprint-test-helpers.js';
import { customizationServices } from './__fixtures__/customization-services.js';
import { callerOf, observedPool } from './__fixtures__/entities-query-helpers.js';
import {
  type ExceptionsWorld,
  inTheFuture,
  MODERATOR,
  openExceptionsWorld,
} from './__fixtures__/rule-exceptions-helpers.js';
import { HAS_LANGUAGE, HAS_OWNER } from './__fixtures__/rule-results-helpers.js';
import { LEVELS } from './__fixtures__/scorecard-group-helpers.js';
import { PORT_LEVELS, refusal } from './__fixtures__/scorecard-helpers.js';
import { onlySpan } from './__fixtures__/telemetry-assertions.js';
import type { CatalogContext } from '../domain/context.js';
import type { CatalogLayout } from '../domain/layout.js';
import { createBlueprintService } from './blueprints.js';
import { createEntityService } from './entities.js';
import { bootstrapSystemBlueprints } from './system-blueprints.js';

type Json = Record<string, unknown>;

interface AuditRow {
  readonly seq: string;
  readonly occurred_at: Date;
  readonly actor_type: string;
  readonly actor_id: string;
  readonly on_behalf_of_type: string | null;
  readonly on_behalf_of_id: string | null;
  readonly action: string;
  readonly resource_kind: string;
  readonly resource_id: string;
  readonly resource_name: string | null;
  readonly blueprint_identifier: string | null;
  readonly changed_fields: readonly string[];
  readonly before: Json | null;
  readonly after: Json | null;
  readonly trace_id: string | null;
}

/** What a row says of the change, without when and who. */
const recordOf = (row: AuditRow) => ({
  action: row.action,
  kind: row.resource_kind,
  id: row.resource_id,
  name: row.resource_name,
  blueprint: row.blueprint_identifier,
  changed: row.changed_fields,
  before: row.before,
  after: row.after,
});

const text = { type: 'string', title: { en: 'Text' } };
const blueprintOf = (identifier: string) => ({
  identifier,
  title: { en: identifier },
  schema: { properties: { owner: text, language: text }, required: [] },
  relations: {},
});

const layoutWith = (hidden: boolean): CatalogLayout => ({
  table: {
    columns: [
      { id: 'title', hidden: false },
      { id: 'property:owner', hidden },
    ],
  },
});
const registerBy = (...teams: string[]) => ({ entities: { register: { teams } } });
const config = (pageSize: number) => ({ formatVersion: 1 as const, pageSize });
const APPEARANCE = {
  displayName: 'Acme',
  icon: 'Rocket',
  banner: { text: { en: 'Maintenance tonight' }, level: 'warning' as const },
};
const CARD = {
  identifier: 'production',
  title: 'Production',
  levels: PORT_LEVELS,
  rules: [HAS_OWNER],
};
const GROUP_RULE = { ...HAS_OWNER, level: 'Bronze' };
const HAS_ALSO = { ...HAS_LANGUAGE, level: 'Bronze' };
/** The blueprints are in alphabetical order, so the order written is the one that is read. */
const GROUP = {
  identifier: 'readiness',
  title: 'Readiness',
  levels: LEVELS,
  blueprints: ['library', 'service'],
  rules: [GROUP_RULE],
};
const member = (blueprint: string, rules: readonly Json[]) => ({
  identifier: `${blueprint}_readiness`,
  title: 'Readiness',
  levels: LEVELS,
  rules,
});
const groupRecord = (rules: readonly Json[]) => ({
  identifier: 'readiness',
  title: 'Readiness',
  levels: LEVELS,
  rules,
  scorecards: [member('library', rules), member('service', rules)],
});
/** Its scorecards as a list, whether they are stored as one or by blueprint. */
const withList = (value: Json | null): Json | null =>
  value && { ...value, scorecards: Object.values((value['scorecards'] ?? {}) as Json) };

const servicesOf = (pool: Pool) => ({
  ...customizationServices({ pool, authz }),
  blueprints: createBlueprintService({ pool, authz }),
  entities: createEntityService({ pool, authz }),
});
type Services = ReturnType<typeof servicesOf>;

let world: ExceptionsWorld;
let harness: TelemetryTestHarness;
let services: Services;

beforeAll(async () => {
  if ('error' in registration) throw registration.error;
  ({ harness } = registration);
  world = await openExceptionsWorld();
  services = servicesOf(world.app);
}, 60_000);

afterAll(async () => {
  await world.end();
}, 60_000);

/** The administrator `ana` of a new tenant, with `service`, `library` and two teams. */
async function newTenant(): Promise<CatalogContext> {
  const tenantId = randomTenantId();
  await bootstrapSystemBlueprints({ pool: world.app, authz }, tenantId);
  const admin = callerOf(tenantId, { id: 'ana' });
  for (const name of ['service', 'library']) {
    await services.blueprints.create(admin, blueprintOf(name));
  }
  for (const identifier of ['platform', 'security']) {
    await services.entities.create(
      { ...admin, actor: { type: 'system', id: 'seed' } },
      { blueprint: '_team', identifier, title: identifier },
    );
  }
  return admin;
}

async function rowsOf({ tenantId }: CatalogContext): Promise<AuditRow[]> {
  const { rows } = await world.owner.query<AuditRow>(
    'select * from audit_event where tenant_id = $1 order by seq',
    [tenantId],
  );
  return rows;
}
const recordsOf = async (by: CatalogContext) => (await rowsOf(by)).map(recordOf);

async function lastSeq({ tenantId }: CatalogContext): Promise<string | undefined> {
  const { rows } = await world.owner.query<{ last_seq: string }>(
    'select last_seq from catalog_tenant_sequence where tenant_id = $1',
    [tenantId],
  );
  return rows[0]?.last_seq;
}

const on = (blueprint: string) => ({ blueprint });
const sharedView = (name = 'All', pageSize = 10) => ({
  ...on('service'),
  visibility: 'shared' as const,
  name,
  config: config(pageSize),
});

describe('Who, when and what (015 task 2.2; spec "A permission")', () => {
  it('an administrator adds a team to the list of a blueprint', async () => {
    const admin = await newTenant();
    const { blueprintPermissions: permissions } = services;
    const from = Date.now();

    await permissions.set(admin, { ...on('service'), permissions: registerBy('platform') });
    await permissions.set(admin, {
      ...on('service'),
      permissions: registerBy('platform', 'security'),
      expectedVersion: 1,
    });

    const common = {
      kind: 'blueprint_permissions',
      id: 'service',
      name: null,
      blueprint: 'service',
      changed: ['entities'],
    };
    const rows = await rowsOf(admin);
    expect(rows.map(recordOf)).toEqual([
      { ...common, action: 'created', before: null, after: registerBy('platform') },
      {
        ...common,
        action: 'updated',
        before: registerBy('platform'),
        after: registerBy('platform', 'security'),
      },
    ]);
    for (const row of rows) {
      expect(row).toMatchObject({
        actor_type: 'user',
        actor_id: 'ana',
        on_behalf_of_type: null,
        on_behalf_of_id: null,
      });
      expect(Math.abs(row.occurred_at.getTime() - from)).toBeLessThan(60_000);
    }
  });

  it('somebody on behalf of a person, with the trace of the operation', async () => {
    const admin = await newTenant();
    await harness.reset();

    await services.layouts.set(
      {
        ...admin,
        actor: { type: 'agent', id: 'helper', onBehalfOf: { type: 'user', id: 'ana' } },
      },
      { ...on('service'), layout: layoutWith(true) },
    );

    expect(await rowsOf(admin)).toMatchObject([
      {
        actor_type: 'agent',
        actor_id: 'helper',
        on_behalf_of_type: 'user',
        on_behalf_of_id: 'ana',
        trace_id: onlySpan(harness.spanExporter, 'catalog.layout.set').spanContext().traceId,
      },
    ]);
  });
});

describe('Each kind (015 task 2.2; design D1, D3)', () => {
  it('a layout, and a reset with none adds nothing', async () => {
    const admin = await newTenant();
    const { layouts } = services;

    await layouts.set(admin, { ...on('service'), layout: layoutWith(false) });
    await layouts.set(admin, {
      ...on('service'),
      layout: layoutWith(true),
      expectedVersion: 1,
    });
    await layouts.reset(admin, on('service'));
    await layouts.reset(admin, on('service'));

    const common = { kind: 'layout', id: 'service', name: null, blueprint: 'service' };
    const changed = ['table'];
    expect(await recordsOf(admin)).toEqual([
      { ...common, action: 'created', changed, before: null, after: layoutWith(false) },
      {
        ...common,
        action: 'updated',
        changed,
        before: layoutWith(false),
        after: layoutWith(true),
      },
      { ...common, action: 'deleted', changed, before: layoutWith(true), after: null },
    ]);
  });

  it('a shared view, and a personal one adds nothing', async () => {
    const admin = await newTenant();
    const { views } = services;

    const personal = await views.create(admin, {
      ...on('service'),
      visibility: 'personal',
      name: 'Mine',
      config: config(20),
    });
    await views.update(admin, {
      id: personal.id,
      name: 'Still mine',
      config: config(50),
      expectedVersion: 1,
    });
    await views.delete(admin, { id: personal.id });
    const { id } = await views.create(admin, sharedView());
    await views.update(admin, { id, name: 'Everything', config: config(10), expectedVersion: 1 });
    await views.delete(admin, { id });

    const common = { kind: 'saved_view', id, blueprint: 'service' };
    const first = { name: 'All', config: config(10) };
    const second = { name: 'Everything', config: config(10) };
    const all = ['config', 'name'];
    expect(await recordsOf(admin)).toEqual([
      { ...common, action: 'created', name: 'All', changed: all, before: null, after: first },
      {
        ...common,
        action: 'updated',
        name: 'Everything',
        changed: ['name'],
        before: first,
        after: second,
      },
      {
        ...common,
        action: 'deleted',
        name: 'Everything',
        changed: all,
        before: second,
        after: null,
      },
    ]);
  });

  it('the appearance', async () => {
    const admin = await newTenant();
    const { icon, ...withoutIcon } = APPEARANCE;

    await services.appearance.set(admin, APPEARANCE);
    await services.appearance.set(admin, { ...withoutIcon, expectedVersion: 1 });

    const common = { kind: 'appearance', id: 'appearance', name: null, blueprint: null };
    expect(await recordsOf(admin)).toEqual([
      {
        ...common,
        action: 'created',
        changed: ['banner', 'displayName', 'icon'],
        before: null,
        after: { ...withoutIcon, icon },
      },
      {
        ...common,
        action: 'updated',
        changed: ['icon'],
        before: APPEARANCE,
        after: withoutIcon,
      },
    ]);
  });

  it('a scorecard', async () => {
    const admin = await newTenant();
    const { scorecards } = services;
    const changedCard = { ...CARD, title: 'Ready', rules: [HAS_OWNER, HAS_LANGUAGE] };
    const key = { ...on('service'), scorecard: 'production' };

    await scorecards.create(admin, { ...on('service'), ...CARD });
    await scorecards.update(admin, { ...key, ...changedCard, expectedVersion: 1 });
    await scorecards.delete(admin, key);

    const common = { kind: 'scorecard', id: 'production', blueprint: 'service' };
    const all = ['identifier', 'levels', 'rules', 'title'];
    expect(await recordsOf(admin)).toEqual([
      { ...common, action: 'created', name: 'Production', changed: all, before: null, after: CARD },
      {
        ...common,
        action: 'updated',
        name: 'Ready',
        changed: ['rules', 'title'],
        before: CARD,
        after: changedCard,
      },
      {
        ...common,
        action: 'deleted',
        name: 'Ready',
        changed: all,
        before: changedCard,
        after: null,
      },
    ]);
  });

  it('a group of scorecards has one record for each operation, with its scorecards', async () => {
    const admin = await newTenant();
    const { scorecardGroups: groups } = services;
    const more = [GROUP_RULE, HAS_ALSO];

    await groups.create(admin, GROUP);
    await groups.update(admin, {
      ...GROUP,
      group: 'readiness',
      rules: more,
      expectedVersion: 1,
    });
    await groups.delete(admin, { group: 'readiness' });

    const common = {
      kind: 'scorecard_group',
      id: 'readiness',
      name: 'Readiness',
      blueprint: null,
    };
    const all = ['identifier', 'levels', 'rules', 'scorecards', 'title'];
    const records = (await recordsOf(admin)).map((record) => ({
      ...record,
      before: withList(record.before),
      after: withList(record.after),
    }));
    expect(records).toEqual([
      {
        ...common,
        action: 'created',
        changed: all,
        before: null,
        after: groupRecord([GROUP_RULE]),
      },
      {
        ...common,
        action: 'updated',
        changed: ['rules', 'scorecards'],
        before: groupRecord([GROUP_RULE]),
        after: groupRecord(more),
      },
      { ...common, action: 'deleted', changed: all, before: groupRecord(more), after: null },
    ]);
  });

  it('each step of an exception', async () => {
    const tenant = await world.broken();
    const { exceptions } = world;
    const [ana, eva] = [tenant.person('ana'), tenant.person('eva', MODERATOR)];
    const since = (await rowsOf(tenant.admin)).length;
    const until = inTheFuture(60);

    const withdrawn = await tenant.ask(ana, { until });
    await exceptions.withdraw(ana, { exception: withdrawn });
    const rejected = await tenant.ask(ana, { until });
    await exceptions.reject(eva, { exception: rejected });
    const revoked = await tenant.ask(ana, { until });
    await exceptions.approve(eva, { exception: revoked });
    await exceptions.revoke(eva, { exception: revoked });

    const asked = (id: string) => ({
      action: 'created',
      kind: 'rule_exception',
      id,
      name: 'has-owner',
      blueprint: 'service',
      changed: ['entity', 'reason', 'scorecard', 'state', 'until'],
      before: null,
      after: {
        state: 'waiting',
        until,
        reason: 'We move to another team',
        scorecard: 'production',
        entity: 'api',
      },
    });
    const decided = (id: string, before: string, after: string) => ({
      ...asked(id),
      action: 'updated',
      changed: ['state'],
      before: { state: before },
      after: { state: after },
    });
    const rows = (await rowsOf(tenant.admin)).slice(since);
    expect(rows.map(recordOf)).toEqual([
      asked(withdrawn),
      decided(withdrawn, 'waiting', 'withdrawn'),
      asked(rejected),
      decided(rejected, 'waiting', 'rejected'),
      asked(revoked),
      decided(revoked, 'waiting', 'approved'),
      decided(revoked, 'approved', 'revoked'),
    ]);
    expect(rows.map((row) => row.actor_id)).toEqual([
      'ana',
      'ana',
      'ana',
      'eva',
      'ana',
      'eva',
      'eva',
    ]);
  });

  it('a blueprint that is deleted, with what goes with it', async () => {
    const admin = await newTenant();
    const api = { ...on('service'), identifier: 'api' };
    await services.layouts.set(admin, { ...on('service'), layout: layoutWith(true) });
    await services.layouts.set(admin, { ...on('library'), layout: layoutWith(true) });
    await services.blueprintPermissions.set(admin, {
      ...on('service'),
      permissions: registerBy('platform'),
    });
    const one = await services.views.create(admin, sharedView('One'));
    const two = await services.views.create(admin, sharedView('Two', 20));
    await services.views.create(admin, { ...sharedView('Mine'), visibility: 'personal' });
    const second = { ...CARD, identifier: 'second', title: 'Second' };
    for (const card of [CARD, second]) {
      await services.scorecards.create(admin, { ...on('service'), ...card });
    }
    await services.entities.create(admin, { ...api, title: 'api' });
    const before = await rowsOf(admin);
    expect(before).toHaveLength(7);

    // It still has an entity, so it is refused.
    await expectCatalogErrorCode(
      services.blueprints.delete(admin, { identifier: 'service' }),
      'CATALOG_REFERENCE_VIOLATION',
    );
    expect(await rowsOf(admin)).toEqual(before);
    await services.entities.delete(admin, api);
    await services.blueprints.delete(admin, { identifier: 'service' });

    const gone = (kind: string, id: string, name: string | null, value: Json) => ({
      action: 'deleted',
      kind,
      id,
      name,
      blueprint: 'service',
      changed: Object.keys(value).sort(),
      before: value,
      after: null,
    });
    const expected = [
      gone('layout', 'service', null, { ...layoutWith(true) }),
      gone('blueprint_permissions', 'service', null, registerBy('platform')),
      gone('saved_view', one.id, 'One', { name: 'One', config: config(10) }),
      gone('saved_view', two.id, 'Two', { name: 'Two', config: config(20) }),
      gone('scorecard', 'production', 'Production', CARD),
      gone('scorecard', 'second', 'Second', second),
    ];
    const records = (await rowsOf(admin)).slice(before.length).map(recordOf);
    expect(records).toHaveLength(expected.length);
    // Nothing says in which order they are.
    expect(records).toEqual(expect.arrayContaining(expected));
    const { rows: changes } = await world.owner.query(
      `select 1 from catalog_change_event where tenant_id = $1 and action = 'deleted'
          and resource_kind = 'blueprint' and resource_identifier = 'service'`,
      [admin.tenantId],
    );
    expect(changes).toHaveLength(1);
  });
});

describe('What leaves no record (015 task 2.2; design D2)', () => {
  it('a blueprint and an entity: their changes are in the other table', async () => {
    const admin = await newTenant();
    const api = { ...on('service'), identifier: 'api', title: 'api' };
    await services.entities.create(admin, api);
    await services.entities.upsert(admin, { ...api, title: 'The API', mode: 'merge' });
    await services.blueprints.update(admin, { ...blueprintOf('service'), title: { en: 'Other' } });
    // To know that the records are written.
    await services.layouts.set(admin, { ...on('service'), layout: layoutWith(true) });

    expect((await rowsOf(admin)).map((row) => row.resource_kind)).toEqual(['layout']);
  });

  it('what is saved again as it was', async () => {
    const admin = await newTenant();
    const { layouts, blueprintPermissions, appearance, views, scorecards, scorecardGroups } =
      services;
    const layout = { ...on('service'), layout: layoutWith(true) };
    const permissions = { ...on('service'), permissions: registerBy('platform') };
    await layouts.set(admin, layout);
    await blueprintPermissions.set(admin, permissions);
    await appearance.set(admin, APPEARANCE);
    const { id } = await views.create(admin, sharedView());
    await scorecards.create(admin, { ...on('service'), ...CARD });
    await scorecardGroups.create(admin, GROUP);
    const [rows, seq] = [await rowsOf(admin), await lastSeq(admin)];
    expect(rows).toHaveLength(6);

    const expectedVersion = 1;
    await layouts.set(admin, { ...layout, expectedVersion });
    await blueprintPermissions.set(admin, { ...permissions, expectedVersion });
    await appearance.set(admin, { ...APPEARANCE, expectedVersion });
    await views.update(admin, { id, name: 'All', config: config(10), expectedVersion });
    await scorecards.update(admin, {
      ...on('service'),
      scorecard: 'production',
      ...CARD,
      expectedVersion,
    });
    await scorecardGroups.update(admin, {
      ...GROUP,
      group: 'readiness',
      expectedVersion,
    });

    expect(await rowsOf(admin)).toEqual(rows);
    expect(await lastSeq(admin)).toBe(seq);
  });

  it('what is refused: nobody allows it, another version, or it is not valid', async () => {
    const admin = await newTenant();
    const outsider: CatalogContext = {
      ...admin,
      actor: { type: 'user', id: 'bob' },
      principal: { roles: ['member'] },
    };
    const layout = { ...on('service'), layout: layoutWith(true) };
    const permissions = { ...on('service'), permissions: registerBy('platform') };
    await services.layouts.set(admin, layout);
    const rows = await rowsOf(admin);
    expect(rows).toHaveLength(1);

    const unknown = { table: { columns: [{ id: 'property:missing', hidden: false }] } };
    const calls: readonly [string, () => Promise<unknown>][] = [
      ['AUTH_FORBIDDEN', () => services.layouts.reset(outsider, on('service'))],
      ['AUTH_FORBIDDEN', () => services.blueprintPermissions.set(outsider, permissions)],
      ['AUTH_FORBIDDEN', () => services.appearance.set(outsider, APPEARANCE)],
      ['AUTH_FORBIDDEN', () => services.views.create(outsider, sharedView())],
      ['AUTH_FORBIDDEN', () => services.scorecards.create(outsider, { ...on('service'), ...CARD })],
      ['AUTH_FORBIDDEN', () => services.scorecardGroups.create(outsider, GROUP)],
      [
        'CATALOG_VERSION_CONFLICT',
        () => services.layouts.set(admin, { ...layout, expectedVersion: 7 }),
      ],
      [
        'CATALOG_VERSION_CONFLICT',
        () => services.blueprintPermissions.set(admin, { ...permissions, expectedVersion: 7 }),
      ],
      [
        'CATALOG_VERSION_CONFLICT',
        () => services.appearance.set(admin, { ...APPEARANCE, expectedVersion: 7 }),
      ],
      [
        'CATALOG_VALIDATION_FAILED',
        () =>
          services.layouts.set(admin, { ...on('service'), layout: unknown, expectedVersion: 1 }),
      ],
      [
        'CATALOG_VALIDATION_FAILED',
        () =>
          services.blueprintPermissions.set(admin, {
            ...on('service'),
            permissions: registerBy('no-such-team'),
          }),
      ],
    ];
    for (const [code, call] of calls) expect(await refusal(call())).toMatchObject({ code });

    expect(await rowsOf(admin)).toEqual(rows);
  });

  const writes: readonly [string, (own: Services, admin: CatalogContext) => Promise<unknown>][] = [
    [
      'permissions',
      (own, admin) =>
        own.blueprintPermissions.set(admin, {
          ...on('service'),
          permissions: registerBy('platform'),
        }),
    ],
    [
      'a layout',
      (own, admin) => own.layouts.set(admin, { ...on('service'), layout: layoutWith(true) }),
    ],
    ['a shared view', (own, admin) => own.views.create(admin, sharedView())],
    ['the appearance', (own, admin) => own.appearance.set(admin, APPEARANCE)],
    ['a scorecard', (own, admin) => own.scorecards.create(admin, { ...on('service'), ...CARD })],
    ['a group', (own, admin) => own.scorecardGroups.create(admin, GROUP)],
  ];
  it.each(writes)('%s whose transaction fails at the end', async (_what, write) => {
    const admin = await newTenant();
    const isCommit = /^\s*commit\b/i;
    const isWrite = /\binsert\s+into\b|\bdelete\s+from\b|^\s*update\b/i;
    let last: string | undefined;
    const { pool } = observedPool(world.app, {
      statement: ({ text: sent }) => {
        if (isWrite.test(sent)) last = sent;
        if (!isCommit.test(sent) || last === undefined) return undefined;
        return Promise.reject(new Error('the commit fails'));
      },
    });

    const [result] = await Promise.allSettled([write(servicesOf(pool), admin)]);

    expect(result.status).toBe('rejected');
    // Its record was the last write, and it went with the rest.
    expect(last).toMatch(/\binsert\s+into\s+"?audit_event\b/i);
    expect(await rowsOf(admin)).toEqual([]);
  });
});

describe('One order for both tables (015 task 2.2; design D1)', () => {
  it('with many writes at the same time no seq is repeated, and it is the order of the commits', async () => {
    const admin = await newTenant();
    const { tenantId } = admin;
    /** In one statement, so both tables are seen at the same moment. */
    const seen = async (): Promise<{ readonly seq: number; readonly source: string }[]> => {
      const { rows } = await world.owner.query<{ seq: string; source: string }>(
        `select seq, 'change' as source from catalog_change_event where tenant_id = $1
          union all select seq, 'audit' from audit_event where tenant_id = $1`,
        [tenantId],
      );
      return rows.map(({ seq, source }) => ({ seq: Number(seq), source }));
    };
    const before = await seen();

    const state = { isWriting: true };
    const numbers = Array.from({ length: 15 }, (_, index) => String(index));
    const writing = Promise.all(
      numbers.flatMap((number) => [
        services.views.create(admin, sharedView(`View ${number}`)),
        services.entities.create(admin, {
          ...on('library'),
          identifier: `lib-${number}`,
          title: number,
        }),
      ]),
    ).finally(() => {
      state.isWriting = false;
    });
    const snapshots = [before];
    const reading = (async () => {
      while (state.isWriting) snapshots.push(await seen());
    })();
    await Promise.all([writing, reading]);
    const after = await seen();
    snapshots.push(after);

    const own = after.slice().sort((a, b) => a.seq - b.seq);
    expect(own.filter(({ source }) => source === 'audit')).toHaveLength(15);
    expect(own.filter(({ source }) => source === 'change')).toHaveLength(before.length + 15);
    expect(new Set(own.map(({ seq }) => seq)).size).toBe(own.length);
    // One that is committed later never has a lower number than one that somebody could see.
    let highest = 0;
    let known = new Set<number>();
    for (const snapshot of snapshots) {
      const seqs = snapshot.map(({ seq }) => seq);
      const late = seqs.filter((seq) => !known.has(seq) && seq <= highest);
      expect(late).toEqual([]);
      known = new Set(seqs);
      highest = Math.max(highest, ...seqs);
    }
  });

  it('another organization sees no record', async () => {
    const [admin, other] = [await newTenant(), await newTenant()];
    await services.layouts.set(admin, { ...on('service'), layout: layoutWith(true) });

    const count = ({ tenantId }: CatalogContext) =>
      withTenantTransaction(world.app, { tenantId }, async (client) => {
        const { rows } = await client.query<{ tenant_id: string }>(
          'select tenant_id from audit_event',
        );
        return rows.map((row) => row.tenant_id);
      });

    expect(await count(admin)).toEqual([admin.tenantId]);
    expect(await count(other)).toEqual([]);
  });
});
