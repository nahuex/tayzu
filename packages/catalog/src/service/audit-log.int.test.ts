/**
 * Task 3.2 of 015-platform-admin-audit-log (design D1, D3, D4, D5, Q15; spec `audit-log`,
 * "Administrators read the log of the organization"), against PostgreSQL and the real Cerbos with the
 * repo's `policies/`.
 *
 * > - **A member**: WHEN a member asks for the log THEN it is refused
 * > - **What somebody did in a week**: WHEN an administrator filters by a person and two dates THEN
 * >   they see only what that person changed between them, whatever the kind
 * > - **Something changes while they read**: GIVEN an administrator on the first page WHEN new records
 * >   are written and they ask for the next page THEN no record is repeated or missing
 */
import { SeverityNumber } from '@opentelemetry/api-logs';
import { afterAll, beforeAll, beforeEach, describe, expect, it } from 'vitest';

// Import order is load-bearing: the harness must register before any module
// that creates instruments at import time (see pipeline.int.test.ts).
import { registration, type TelemetryTestHarness } from './__fixtures__/registered-harness.js';
import {
  type AuditPage,
  auditLogOf,
  bytesOf,
  DAY,
  daysAgo,
  MIB,
  namesOf,
  rowsOf,
} from './__fixtures__/audit-log-helpers.js';
import { authz } from './__fixtures__/authz-test-helpers.js';
import { randomTenantId } from './__fixtures__/blueprint-test-helpers.js';
import { callerOf, observedPool } from './__fixtures__/entities-query-helpers.js';
import {
  ADMIN,
  MODERATOR,
  memberOf,
  openPermissionsWorld,
  type PermissionsWorld,
} from './__fixtures__/entity-permissions-helpers.js';
import { allPages } from './__fixtures__/rule-exceptions-helpers.js';
import { refusal } from './__fixtures__/scorecard-helpers.js';
import { finishedLogRecords, onlySpan } from './__fixtures__/telemetry-assertions.js';
import { createBlueprintService } from './blueprints.js';

const ANA = { type: 'user', id: 'ana' };
const EVA = { type: 'user', id: 'eva' };
const HELPER = { type: 'agent', id: 'helper' };
const MINUTE = 60_000;
const LOG_READ = 'catalog.audit.log_read';
const SPAN = 'catalog.audit_log.list';

let world: PermissionsWorld;
let harness: TelemetryTestHarness;
let log: ReturnType<typeof auditLogOf>;

beforeAll(async () => {
  if ('error' in registration) throw registration.error;
  ({ harness } = registration);
  world = await openPermissionsWorld();
  log = auditLogOf({ pool: world.app });
}, 60_000);

beforeEach(async () => {
  await harness.reset();
});

afterAll(async () => {
  await world.end();
}, 60_000);

/** An organization with no row, and its administrator. */
function newTenant() {
  const tenantId = randomTenantId();
  const admin = callerOf(tenantId, { id: 'root' });
  return {
    tenantId,
    admin,
    ...rowsOf(world.owner, tenantId),
    ids: async (input: object = {}) => idsOf(await log.list(admin, input)),
    pages: (input: object = {}) =>
      allPages((cursor) => log.list(admin, { ...input, ...(cursor !== undefined && { cursor }) })),
  };
}
const idsOf = ({ items }: Pick<AuditPage, 'items'>) => items.map(({ id }) => id);
const newestFirst = (ids: readonly string[]) => [...ids].reverse();

describe('What a record says (015 task 3.2; design D3, Q15)', () => {
  it('both tables in one order, the newest first, with their known fields and no other', async () => {
    const { change, record, admin } = newTenant();
    const at = new Date('2026-05-04T10:20:30.000Z');
    const hidden = { cause: { runId: 'marker-cause' }, trace: 'marker-trace' };
    const first = {
      title: 'The api',
      icon: 'Rocket',
      spec: { properties: { tier: 'gold' }, relations: { ownerTeam: 'alpha' } },
      status: { properties: { health: 'good' }, relations: {} },
    };
    const values = ({ spec, ...rest }: typeof first) => ({ ...rest, ...spec });
    const second = {
      ...first,
      title: 'New name',
      spec: { ...first.spec, properties: { tier: 'silver' } },
    };
    const definition = {
      title: { en: 'Service' },
      description: { en: 'What runs' },
      icon: 'Cube',
      schema: { properties: {} },
      statusSchema: { properties: {} },
      relations: {},
      mirrorProperties: {},
      calculationProperties: { double: { title: { en: 'Double' } } },
      aggregationProperties: {},
    };
    const table = { table: { columns: [] } };

    const ids = [
      await change({
        ...{ at, action: 'created', kind: 'blueprint', id: 'service' },
        snapshot: { ...definition, identifier: 'service', version: 1 },
        ...hidden,
      }),
      await change({ at, action: 'created', snapshot: first, ...hidden }),
      await record({ at, blueprint: 'service', before: table, after: {}, trace: 'marker-trace' }),
      await change({ at, by: HELPER, behalfOf: EVA, snapshot: second, ...hidden }),
      await record({
        ...{ at, by: EVA, action: 'created', kind: 'invitation', id: 'inv-1' },
        ...{ name: 'new@example.com', changed: ['role', 'state'] },
      }),
      await change({ at, action: 'deleted', snapshot: second, ...hidden }),
    ];
    const names = namesOf({ ana: 'Ana Pérez', helper: 'Nobody asks for it' });
    const { items, ...rest } = await auditLogOf({
      pool: world.app,
      readNames: names.readNames,
    }).list(admin);

    const ana = { ...ANA, name: 'Ana Pérez' };
    const eva = { ...EVA, name: null };
    const occurredAt = at.toISOString();
    const entity = { occurredAt, kind: 'entity', blueprint: 'service' };
    const all = ['icon', 'properties', 'relations', 'status', 'title'];
    expect(rest, 'there is nothing older').toEqual({});
    expect(items).toEqual([
      {
        ...entity,
        id: ids[5],
        actor: ana,
        action: 'deleted',
        resource: { id: 'api', name: 'New name' },
        changedFields: all,
        before: values(second),
        after: null,
      },
      {
        id: ids[4],
        occurredAt,
        actor: eva,
        action: 'created',
        kind: 'invitation',
        resource: { id: 'inv-1', name: 'new@example.com' },
        blueprint: null,
        // Its values were too large.
        changedFields: ['role', 'state'],
        before: null,
        after: null,
      },
      {
        ...entity,
        id: ids[3],
        actor: { ...HELPER, name: null },
        onBehalfOf: eva,
        action: 'updated',
        resource: { id: 'api', name: 'New name' },
        changedFields: ['properties', 'title'],
        before: values(first),
        after: values(second),
      },
      {
        id: ids[2],
        occurredAt,
        actor: ana,
        action: 'updated',
        kind: 'layout',
        resource: { id: 'service', name: null },
        blueprint: 'service',
        changedFields: ['table'],
        before: table,
        after: {},
      },
      {
        ...entity,
        id: ids[1],
        actor: ana,
        action: 'created',
        resource: { id: 'api', name: 'The api' },
        changedFields: all,
        before: null,
        after: values(first),
      },
      {
        id: ids[0],
        occurredAt,
        actor: ana,
        action: 'created',
        kind: 'blueprint',
        resource: { id: 'service', name: { en: 'Service' } },
        blueprint: 'service',
        changedFields: Object.keys(definition).sort(),
        before: null,
        after: definition,
      },
    ]);
    expect([...new Set(names.asked)].sort(), 'only people have a name').toEqual(['ana', 'eva']);
    expect(JSON.stringify(items)).not.toContain('marker');
  });

  it('the changes as the services write them, and one that changes nothing', async () => {
    const tenant = await world.tenant();
    const { admin } = tenant;
    await tenant.put('api', { properties: { tier: 'gold' } });
    await tenant.change(admin, 'api', { properties: { tier: 'silver' } });
    await tenant.observe(admin, 'api');
    await tenant.remove(admin, 'api');
    const blueprints = createBlueprintService({ pool: world.app, authz });
    const library = {
      identifier: 'library',
      title: { en: 'Library' },
      schema: { properties: {} },
    };
    await blueprints.create(admin, library);
    await blueprints.update(admin, library);

    const { items } = await log.list(admin, { resource: 'api' });

    expect(items.map(({ action, changedFields }) => [action, changedFields])).toEqual([
      ['deleted', expect.arrayContaining(['properties', 'status', 'title'])],
      ['updated', ['status']],
      ['updated', ['properties']],
      ['created', expect.arrayContaining(['properties', 'title'])],
    ]);
    expect(items[0]).toMatchObject({ before: { status: { properties: { health: 'good' } } } });
    expect(items[2]).toMatchObject({
      before: { properties: { tier: 'gold' } },
      after: { properties: { tier: 'silver' } },
    });
    const saved = (await log.list(admin, { kinds: ['blueprint'], resource: 'library' })).items;
    expect(saved).toMatchObject([
      { action: 'updated', changedFields: [], resource: { name: { en: 'Library' } } },
      { action: 'created', changedFields: expect.arrayContaining(['schema', 'title']) as string[] },
    ]);
    expect(saved[0]?.before).toEqual(saved[0]?.after);
    expect(saved[0]?.after).toHaveProperty('schema');
    expect(saved[0]?.after).not.toHaveProperty('version');
    expect(saved[0]?.after).not.toHaveProperty('identifier');
  });

  it('the values before are of the previous change, also when the filters leave it out', async () => {
    const { change, admin } = newTenant();
    const titled = (title: string) => ({
      snapshot: { title, spec: { properties: {}, relations: {} }, status: null },
    });
    await change({ action: 'created', by: EVA, at: daysAgo(200), ...titled('First') });
    // Of others: of another kind, of another blueprint, and the end of a timer.
    await change({ id: 'web', ...titled('Web') });
    await change({ blueprint: 'library', ...titled('Library') });
    await change({ kind: 'rule_result', snapshot: { title: 'Result' } });
    await change({ action: 'timer_expired', ...titled('Timer') });
    await change(titled('Second'));

    const { items } = await log.list(admin, { author: ANA, blueprint: 'service', resource: 'api' });

    expect(items).toMatchObject([
      { changedFields: ['title'], before: { title: 'First' }, after: { title: 'Second' } },
    ]);
  });

  it('one that is created again has nothing before', async () => {
    const { change, admin } = newTenant();
    for (const action of ['created', 'deleted', 'created']) await change({ action });

    const { items } = await log.list(admin);

    expect(items.map(({ action, before }) => [action, before === null])).toEqual([
      ['created', true],
      ['deleted', false],
      ['created', true],
    ]);
  });

  it('no result of a rule, no timer and no entity of a workflow', async () => {
    const { change, record, ids } = newTenant();
    const shown = [await change({ action: 'created' })];
    await change({ kind: 'rule_result', blueprint: '_rule_result' });
    await change({ action: 'timer_expired' });
    await change({ blueprint: '_workflow', id: 'deploy' });
    shown.push(await record({ kind: 'workflow', id: 'deploy' }));

    expect(await ids()).toEqual(newestFirst(shown));
    expect(await ids({ pageSize: 2 })).toEqual(newestFirst(shown));
  });
});

describe('The filters (015 task 3.2; design D5)', () => {
  it('each kind, and people and teams are not entities', async () => {
    const { change, record, ids } = newTenant();
    const byKind: Record<string, string> = {
      blueprint: await change({ kind: 'blueprint', id: 'service' }),
      entity: await change(),
      person: await change({ blueprint: '_user', id: 'ana@example.com' }),
      team: await change({ blueprint: '_team', id: 'alpha' }),
    };
    for (const kind of [
      ...['blueprint_permissions', 'layout', 'saved_view', 'appearance', 'scorecard'],
      ...['scorecard_group', 'rule_exception', 'workflow', 'workflow_secret'],
      ...['workflow_signing_key', 'integration', 'invitation', 'credential', 'sso_account'],
      ...['second_factor', 'organization'],
    ]) {
      byKind[kind] = await record({ kind });
    }

    for (const [kind, id] of Object.entries(byKind)) {
      expect(await ids({ kinds: [kind] }), kind).toEqual([id]);
    }
    expect(await ids({ kinds: ['layout', 'person'] })).toEqual([
      byKind['layout'],
      byKind['person'],
    ]);
    expect(await ids()).toHaveLength(20);
  });

  it('a person is who did it, or on behalf of whom, and another author is by type and id', async () => {
    const { change, record, ids } = newTenant();
    const own = await change({ by: ANA });
    const behalf = await record({ by: HELPER, behalfOf: ANA });
    const forEva = await change({ by: HELPER, behalfOf: EVA });
    // None of these is the person `ana`.
    const workflow = await change({ by: { type: 'workflow', id: 'ana' } });
    await change({ by: HELPER, behalfOf: { type: 'integration', id: 'ana' } });
    await record({ by: ANA, behalfOf: EVA });
    await record({ by: { type: 'integration', id: 'ana' } });

    expect(await ids({ author: ANA })).toEqual([behalf, own]);
    expect(await ids({ author: { type: 'workflow', id: 'ana' } })).toEqual([workflow]);
    expect(await ids({ author: HELPER })).toHaveLength(3);
    expect(await ids({ author: HELPER })).toEqual(expect.arrayContaining([behalf, forEva]));
    expect(await ids({ author: { type: 'user', id: 'nobody' } })).toEqual([]);
  });

  it('the actions, and the status of an entity is a change of it', async () => {
    const { change, record, ids } = newTenant();
    const created = [await change({ action: 'created' }), await record({ action: 'created' })];
    const updated = [await change({ action: 'status_updated' }), await change(), await record()];
    const deleted = [await change({ action: 'deleted' }), await record({ action: 'deleted' })];

    expect(await ids({ actions: ['created'] })).toEqual(newestFirst(created));
    expect(await ids({ actions: ['updated'] })).toEqual(newestFirst(updated));
    expect(await ids({ actions: ['created', 'deleted'] })).toEqual(
      newestFirst([...created, ...deleted]),
    );
  });

  it('a blueprint, with what belongs to it, and a resource', async () => {
    const { change, record, ids } = newTenant();
    const own = [
      await change({ kind: 'blueprint', id: 'service' }),
      await change({ id: 'api' }),
      await record({ kind: 'scorecard', id: 'production', blueprint: 'service' }),
    ];
    const library = await change({ blueprint: 'library', id: 'api' });
    await record({ kind: 'appearance', id: 'appearance' });

    expect(await ids({ blueprint: 'service' })).toEqual(newestFirst(own));
    expect(await ids({ resource: 'api' })).toEqual([library, own[1]]);
    expect(await ids({ resource: 'production' })).toEqual([own[2]]);
    expect(await ids({ blueprint: 'service', resource: 'api' })).toEqual([own[1]]);
  });

  it('from and to, when the dates are not in the order of the records', async () => {
    const { change, record, ids } = newTenant();
    const start = Date.parse('2026-05-04T00:00:00.000Z');
    const rows: { id: string; at: number }[] = [];
    for (let index = 0; index < 60; index += 1) {
      // Up to 25 minutes before or after its turn.
      const at = start + index * 10 * MINUTE + (((index * 37) % 51) - 25) * MINUTE;
      const write = index % 3 === 0 ? record : change;
      rows.push({ id: await write({ at: new Date(at) }), at });
    }

    for (const [first, last] of [
      [10, 40],
      [0, 5],
      [55, 59],
      [25, 26],
    ] as const) {
      const [from, to] = [rows[first]?.at ?? 0, rows[last]?.at ?? 0].sort((a, b) => a - b) as [
        number,
        number,
      ];
      const between = (low: number, high: number) =>
        newestFirst(rows.filter(({ at }) => at >= low && at < high).map(({ id }) => id));
      const iso = (at: number) => new Date(at).toISOString();
      const size = { pageSize: 200 };
      expect(await ids({ ...size, from: iso(from), to: iso(to) })).toEqual(between(from, to));
      expect(await ids({ ...size, from: iso(from) })).toEqual(between(from, Infinity));
      expect(await ids({ ...size, to: iso(to) })).toEqual(between(0, to));
    }
  });

  it('dates before and after every change, and of years that PostgreSQL does not take', async () => {
    const { change, ids } = newTenant();
    const id = await change({ at: daysAgo(1) });
    const everything = [
      ['0000-01-01T00:00:00Z', '9999-12-31T23:59:59-14:00'],
      ['0001-01-01T00:00:00Z', '9999-12-31T23:59:59Z'],
    ] as const;
    for (const [from, to] of everything) {
      expect(await ids({ from, to })).toEqual([id]);
      expect(await ids({ from: to })).toEqual([]);
      expect(await ids({ to: from })).toEqual([]);
    }
  });

  it('What somebody did in a week', async () => {
    const { change, record, pages } = newTenant();
    const [from, to] = [daysAgo(14), daysAgo(7)];
    const during = daysAgo(10);
    await change({ at: daysAgo(15) });
    const own = [
      await change({ at: from }),
      await change({ at: during, blueprint: '_team', id: 'alpha' }),
      await record({ at: during, kind: 'integration', by: HELPER, behalfOf: ANA }),
    ];
    await record({ at: during, by: EVA });
    await change({ at: to });
    const week = { author: ANA, from: from.toISOString(), to: to.toISOString() };

    expect((await pages(week)).flat().map(({ id }) => id)).toEqual(newestFirst(own));
    expect(
      (await pages({ ...week, kinds: ['team'], actions: ['updated'], blueprint: '_team' }))
        .flat()
        .map(({ id }) => id),
    ).toEqual([own[1]]);
  });

  it.each([
    { kinds: [] },
    { kinds: ['rule_result'] },
    { kinds: 'entity' },
    { actions: ['status_updated'] },
    { author: { type: 'user' } },
    { author: { id: 'ana' } },
    { author: { type: 'robot', id: 'ana' } },
    { author: 'ana' },
    { blueprint: 1 },
    { resource: ['api'] },
    { from: 'yesterday' },
    { to: 1_700_000_000 },
    { cursor: 'not a cursor' },
    { pageSize: 0 },
    { pageSize: 201 },
    { pageSize: 1.5 },
    { tenantId: 'another' },
  ])('%j is not valid', async (input) => {
    expect(await refusal(log.list(newTenant().admin, input))).toMatchObject({
      code: 'CATALOG_VALIDATION_FAILED',
    });
  });
});

describe('The pages (015 task 3.2; design D5)', () => {
  it('Something changes while they read', async () => {
    const { tenantId, admin, change, record } = newTenant();
    const ids: string[] = [];
    for (let index = 0; index < 7; index += 1) {
      ids.push(await (index % 2 === 0 ? change : record)());
    }

    const first = await log.list(admin, { pageSize: 3 });
    const added = [await change(), await record()];
    // It has its number already, and it is stored after the second page.
    const slow = await world.owner.connect();
    try {
      await slow.query('begin');
      const late = await rowsOf(slow, tenantId).change({ at: daysAgo(1) });
      const second = await log.list(admin, { pageSize: 3, cursor: first.cursor });
      await slow.query('commit');
      const third = await log.list(admin, { pageSize: 3, cursor: second.cursor });

      expect([first, second, third].map((page) => page.items.length)).toEqual([3, 3, 1]);
      expect([first, second, third].flatMap(idsOf)).toEqual(newestFirst(ids));
      expect(third.cursor).toBeUndefined();
      expect(first.searchedUntil, 'the page is full').toBeUndefined();
      expect(idsOf(await log.list(admin))).toEqual(newestFirst([...ids, ...added, late]));
    } finally {
      await slow.query('rollback');
      slow.release();
    }
  });

  it('has 50 when nobody says how many, and at most 200', async () => {
    const { change, pages, ids } = newTenant();
    for (let index = 0; index < 55; index += 1) await change();

    expect((await pages()).map((page) => page.length)).toEqual([50, 5]);
    expect(await ids({ pageSize: 200 })).toHaveLength(55);
  });

  it('at most 1 MiB of values, and at least one record', async () => {
    const { change, record, pages } = newTenant();
    const filled = (bytes: number) => ({ note: 'x'.repeat(bytes) });
    const ids: string[] = [];
    const half = { before: filled(120_000), after: filled(120_000) };
    for (let index = 0; index < 6; index += 1) ids.push(await record(half));
    const entity = (bytes: number) => ({
      snapshot: { title: 'Large', spec: { properties: filled(bytes), relations: {} } },
    });
    ids.push(await change({ action: 'created', id: 'huge', ...entity(1.2 * MIB) }));
    for (let index = 0; index < 6; index += 1) ids.push(await change(entity(200_000)));

    const answers = await pages();

    expect(answers.flat().map(({ id }) => id)).toEqual(newestFirst(ids));
    for (const items of answers) {
      expect(items.length).toBeGreaterThan(0);
      if (items.length > 1) expect(bytesOf(items)).toBeLessThanOrEqual(MIB);
    }
    expect(answers.length).toBeLessThan(ids.length);
  });
});

describe('90 days at a time (015 task 3.2; design D5)', () => {
  it('an organization idle for a year has its newest records in the first answer', async () => {
    const { change, record, admin } = newTenant();
    const [oldest, older, newest] = [daysAgo(700), daysAgo(450), daysAgo(400)];
    const ids = [
      await change({ at: oldest }),
      await record({ at: older }),
      await change({ at: newest }),
    ];

    const first = await log.list(admin);
    expect(idsOf(first)).toEqual([ids[2], ids[1]]);
    expect(first.searchedUntil).toBe(new Date(first.searchedUntil ?? 0).toISOString());
    const until = Date.parse(first.searchedUntil ?? '');
    expect(until).toBeLessThanOrEqual(older.getTime());
    expect(until).toBeGreaterThan(oldest.getTime());

    const second = await log.list(admin, { cursor: first.cursor });
    expect(idsOf(second)).toEqual([ids[0]]);
    expect(second).not.toHaveProperty('cursor');
    expect(second).not.toHaveProperty('searchedUntil');
  });

  it('with nothing in them, it says until when it looked, and goes on', async () => {
    const { change, admin } = newTenant();
    const only = await change({ at: daysAgo(600), action: 'deleted' });
    for (const days of [200, 100, 0]) await change({ at: daysAgo(days) });

    const answers: AuditPage[] = [];
    let cursor: string | undefined;
    do {
      const answer = await log.list(admin, { actions: ['deleted'], ...(cursor && { cursor }) });
      answers.push(answer);
      cursor = answer.cursor;
    } while (cursor !== undefined && answers.length < 20);

    expect(answers[0]?.items).toEqual([]);
    expect(answers.at(-1)?.items.map(({ id }) => id)).toEqual([only]);
    const until = answers.slice(0, -1).map((page) => Date.parse(page.searchedUntil ?? ''));
    expect(until[0]).toBeGreaterThan(Date.now() - 91 * DAY);
    expect(until).toEqual([...new Set(until)].sort((a, b) => b - a));
    expect(answers.at(-1)).not.toHaveProperty('cursor');
  });

  it('ends at `from`, and starts at `to`', async () => {
    const { change, admin } = newTenant();
    const old = await change({ at: daysAgo(160), action: 'deleted' });
    await change({ at: daysAgo(155) });
    await change({ at: daysAgo(0) });
    const deleted = { actions: ['deleted'] };

    expect(
      await log.list(admin, { ...deleted, from: daysAgo(50).toISOString() }),
      'it is all searched',
    ).toEqual({ items: [] });
    expect(
      idsOf(await log.list(admin, { ...deleted, to: daysAgo(150).toISOString() })),
      'in the first answer',
    ).toEqual([old]);
  });

  it('an organization with no record', async () => {
    expect(await log.list(newTenant().admin)).toEqual({ items: [] });
  });
});

describe('Who reads it (015 task 3.2; design D4)', () => {
  const principals = [
    ['A member', { type: 'user', id: 'ana' }, memberOf('alpha')],
    ['a moderator', { type: 'user', id: 'ana' }, MODERATOR],
    [
      'a service account',
      { type: 'user', id: 'svc-ci' },
      { ...memberOf(), userIdentifier: 'svc-ci' },
    ],
    ['an agent', { type: 'agent', id: 'helper', onBehalfOf: ANA }, memberOf()],
  ] as const;

  it.each(principals)('%s is refused, and nothing says that it was read', async (_, actor, who) => {
    const { tenantId, change } = newTenant();
    await change();

    const refused = await refusal(log.list({ tenantId, actor, principal: who }, {}));

    expect(refused.code).toBe('AUTH_FORBIDDEN');
    await harness.forceFlush();
    expect(finishedLogRecords(harness.logExporter, LOG_READ)).toEqual([]);
  });

  it('without a tenant it is refused', async () => {
    const call = log.list({ actor: ANA, principal: ADMIN }, {});
    expect((await refusal(call)).code).toBe('CATALOG_CONTEXT_REQUIRED');
  });

  it('a record of another organization is never there', async () => {
    const [own, other] = [newTenant(), newTenant()];
    const theirs = [await other.change({ id: 'theirs' }), await other.record({ id: 'theirs' })];
    const mine = await own.change();

    expect(await own.ids()).toEqual([mine]);
    expect(await own.ids({ resource: 'theirs' })).toEqual([]);
    expect(await other.ids()).toEqual(newestFirst(theirs));
  });
});

describe('Its time and its telemetry (015 task 3.2; design D4, T4, "Observability contract")', () => {
  it('has a limit of time, and gives the connection back', async () => {
    const { change, admin } = newTenant();
    await change();
    const { pool } = observedPool(world.app, {
      statement: ({ text }, client) =>
        /\b(catalog_change_event|audit_event)\b/i.test(text)
          ? client.query('select pg_sleep(30)')
          : undefined,
    });

    const refused = await refusal(auditLogOf({ pool, statementTimeoutMs: 100 }).list(admin));

    expect(refused.code).toBe('CATALOG_LIMIT_EXCEEDED');
    expect(world.app.idleCount).toBe(world.app.totalCount);
  });

  it('who read it and the names of the filters, and never what they say', async () => {
    const { tenantId, change, admin } = newTenant();
    await change({ id: 'marker-resource', blueprint: 'marker_blueprint' });

    await log.list(admin, {
      to: '2099-01-02T03:04:05.000Z',
      resource: 'marker-resource',
      blueprint: 'marker_blueprint',
      author: { type: 'user', id: 'ana' },
      pageSize: 7,
    });
    await harness.forceFlush();

    const filters = ['author', 'blueprint', 'resource', 'to'];
    const { attributes } = onlySpan(harness.spanExporter, SPAN);
    expect(attributes).toMatchObject({
      'tayzu.tenant.id': tenantId,
      'tayzu.catalog.operation': 'audit_log.list',
      'tayzu.catalog.result.count': 1,
      'tayzu.catalog.audit_log.filters': filters,
    });
    const read = finishedLogRecords(harness.logExporter, LOG_READ);
    expect(read).toHaveLength(1);
    expect(read[0]?.severityNumber).toBe(SeverityNumber.INFO);
    expect(read[0]?.attributes).toEqual({
      'tayzu.tenant.id': tenantId,
      'tayzu.actor.type': 'user',
      'tayzu.actor.id': 'root',
      'tayzu.catalog.audit_log.filters': filters,
    });
    const told = JSON.stringify([attributes, read.map((entry) => [entry.body, entry.attributes])]);
    for (const value of ['marker', '2099-01', '"ana"']) expect(told).not.toContain(value);
  });
});
