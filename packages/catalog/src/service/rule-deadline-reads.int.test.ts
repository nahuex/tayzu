/**
 * Task 4.5 of 057-scorecard-deadlines (design D2, D5, D6; spec scorecards, "What is late is seen" and
 * "An exception gives more time"): the dates of an entity and of a scorecard, the exceptions of a
 * scorecard, and how many wait for somebody.
 */
import { afterAll, beforeAll, describe, expect, it } from 'vitest';

import { authz } from './__fixtures__/authz-test-helpers.js';
import {
  DENIED,
  type FakePlan,
  observedAuthz,
  observedPool,
} from './__fixtures__/entities-query-helpers.js';
import { daysAfter, within } from './__fixtures__/rule-deadlines-helpers.js';
import {
  ADMIN,
  allPages,
  type ExceptionsTenant,
  type ExceptionsWorld,
  inDays,
  inTheFuture,
  MEMBER,
  MODERATOR,
  MODERATOR_OF_ANOTHER,
  openExceptionsWorld,
  OUTSIDER,
  planOfTeam,
  scansOf,
} from './__fixtures__/rule-exceptions-helpers.js';
import { GOOD, HAS_LANGUAGE, HAS_OWNER, NO_OWNER } from './__fixtures__/rule-results-helpers.js';
import { refusal, scorecardOf } from './__fixtures__/scorecard-helpers.js';
import type { CatalogContext } from '../domain/context.js';
import { createRuleDeadlineService } from './rule-deadline-reads.js';
import { createRuleExceptionService } from './rule-exceptions.js';

type Json = Record<string, unknown>;

let world: ExceptionsWorld;

beforeAll(async () => {
  world = await openExceptionsWorld();
}, 60_000);

afterAll(async () => {
  await world.end();
}, 60_000);

const ANY_MOMENT = /\d{4}-[\d-]+T[\d:.]+Z/;
const SERVICE = { blueprint: 'service' };
const PRODUCTION = { ...SERVICE, scorecard: 'production' };
const NOT_FOUND = { code: 'CATALOG_NOT_FOUND' };
/** Both rules have 30 days, with no reminder. */
const BOTH = scorecardOf('production', [within(HAS_OWNER, 30), within(HAS_LANGUAGE, 30)]);

const deadlinesWith = (plan: FakePlan) =>
  createRuleDeadlineService({ pool: world.app, authz: observedAuthz(() => plan).client });
const exceptionsWith = (plan: FakePlan) =>
  createRuleExceptionService({ pool: world.app, authz: observedAuthz(() => plan).client });

const eva = (tenant: ExceptionsTenant) => tenant.person('eva', MODERATOR);
/** `ana`, who can edit what is of the team. */
const inTeam = (tenant: ExceptionsTenant) =>
  tenant.person('ana', { ...MEMBER, teams: ['platform'] });
const names = (items: readonly { entity: { identifier: string }; rule: string }[]): string[] =>
  items.map(({ entity, rule }) => `${rule}:${entity.identifier}`);

/** `bare` breaks both rules at once, `first` before everybody, and `last` after. */
async function withDates(teams: Readonly<Record<string, string>> = {}) {
  const tenant = await world.broken({ first: NO_OWNER }, { daysAgo: 50, cards: [BOTH], teams });
  const breakAt = async (daysAgo: number, services: Readonly<Record<string, Json>>) => {
    tenant.clock.now = inDays(-daysAgo);
    for (const [entity, properties] of Object.entries(services)) {
      await tenant.write(entity, properties);
    }
    await tenant.settle();
  };
  await breakAt(40, { a: NO_OWNER, b: NO_OWNER, bare: {}, c: NO_OWNER });
  await breakAt(10, { last: NO_OWNER });
  tenant.clock.now = new Date();
  return tenant;
}
/** The five that end at the same time, in any order. */
const EQUAL = ['has-language:bare', 'has-owner:a', 'has-owner:b', 'has-owner:bare', 'has-owner:c'];

describe('The dates of a scorecard (4.5)', () => {
  let tenant: ExceptionsTenant;
  beforeAll(async () => {
    tenant = await withDates({ a: 'platform', last: 'platform', first: 'data' });
  }, 60_000);

  it('the first to end is at the top, with its entity, since when and until when', async () => {
    const { items, ...rest } = await world.deadlines.list(tenant.admin, PRODUCTION);

    expect(rest, 'there are no more').toEqual({ canListExceptions: true });
    expect(names(items)).toHaveLength(7);
    expect(names(items)[0]).toBe('has-owner:first');
    expect(names(items).slice(1, 6).sort()).toEqual(EQUAL);
    expect(names(items)[6]).toBe('has-owner:last');
    expect(items[0]).toEqual({
      entity: { identifier: 'first', title: 'The first' },
      rule: 'has-owner',
      since: tenant.since.toISOString(),
      dueAt: daysAfter(tenant.since, 30).toISOString(),
    });
  });

  it.each([1, 2, 3])(
    'page by page, %i in each: nothing twice and nothing missing',
    async (pageSize) => {
      const { items: all } = await world.deadlines.list(tenant.admin, PRODUCTION);

      const pages = await allPages((cursor) =>
        world.deadlines.list(tenant.admin, {
          ...PRODUCTION,
          pageSize,
          ...(cursor === undefined ? {} : { cursor }),
        }),
      );

      expect(pages.flat()).toEqual(all);
      expect(pages.map(({ length }) => length)).toEqual(
        Array.from({ length: Math.ceil(7 / pageSize) }, (_, page) =>
          Math.min(pageSize, 7 - page * pageSize),
        ),
      );
    },
  );

  it('only what is late, and with `late: false` everything', async () => {
    const listed = async (late: boolean) =>
      names((await world.deadlines.list(tenant.admin, { ...PRODUCTION, late })).items).sort();

    expect(await listed(true)).toEqual([...EQUAL, 'has-owner:first'].sort());
    expect(await listed(false)).toHaveLength(7);
  });

  it('only the entities of the teams of the caller, also with what is late', async () => {
    const mine = async (teams: string[] | undefined, input: Json = {}) => {
      const caller = tenant.person('ana', { ...MEMBER, ...(teams && { teams }) });
      const answer = await world.deadlines.list(caller, { ...PRODUCTION, mine: true, ...input });
      return names(answer.items);
    };

    expect(await mine(['platform'])).toEqual(['has-owner:a', 'has-owner:last']);
    expect(await mine(['platform'], { late: true })).toEqual(['has-owner:a']);
    expect(await mine(['data', 'platform'])).toEqual([
      'has-owner:first',
      'has-owner:a',
      'has-owner:last',
    ]);
    expect(await mine([])).toEqual([]);
    expect(await mine(undefined)).toEqual([]);
  });

  it('Not everything is theirs: they see their own, and nothing says that there is another', async () => {
    const visible = deadlinesWith(planOfTeam('platform'));

    const answer = await visible.list(tenant.admin, { ...PRODUCTION, pageSize: 2 });

    expect(names(answer.items)).toEqual(['has-owner:a', 'has-owner:last']);
    expect(answer.cursor).toBeUndefined();
    const late = await visible.list(tenant.admin, { ...PRODUCTION, late: true, pageSize: 1 });
    expect(names(late.items)).toEqual(['has-owner:a']);
    expect(late.cursor).toBeUndefined();
    const none = await deadlinesWith(DENIED).list(tenant.admin, PRODUCTION);
    expect(none.items).toEqual([]);
    expect(none.cursor).toBeUndefined();
  });

  it.each([
    ['an administrator', ADMIN, true],
    ['a moderator', MODERATOR, true],
    ['a moderator of another blueprint', MODERATOR_OF_ANOTHER, false],
    ['a member', MEMBER, false],
  ])('says whether %s can see the exceptions', async (_who, principal, expected) => {
    const caller = tenant.person('ana', principal);
    const answer = await world.deadlines.list(caller, PRODUCTION);

    expect(answer.canListExceptions).toBe(expected);
    const list = world.exceptions.list(caller, PRODUCTION);
    if (expected) expect((await list).items).toEqual([]);
    else expect(await refusal(list)).toMatchObject({ code: 'AUTH_FORBIDDEN' });
  });
});

describe('What a page takes (4.5)', () => {
  let tenant: ExceptionsTenant;
  let cursors: { readonly deadlines: string; readonly exceptions: string };
  beforeAll(async () => {
    tenant = await withDates();
    await tenant.ask(tenant.person('ana'), { entity: 'a' });
    await tenant.ask(tenant.person('ana'), { entity: 'b' });
    const first = { ...PRODUCTION, pageSize: 1 };
    const { cursor: deadlines } = await world.deadlines.list(tenant.admin, first);
    const { cursor: exceptions } = await world.exceptions.list(tenant.admin, first);
    if (deadlines === undefined || exceptions === undefined) throw new Error('there is one page');
    cursors = { deadlines, exceptions };
  }, 60_000);

  const lists = ['deadlines', 'exceptions'] as const;
  const listed = (name: (typeof lists)[number], input: Json): Promise<unknown> =>
    world[name].list(tenant.admin, { ...PRODUCTION, ...input });
  const base64 = (text: string): string => Buffer.from(text).toString('base64url');

  it.each(lists)('a cursor of %s that is not one of its own is refused', async (name) => {
    const other = name === 'deadlines' ? cursors.exceptions : cursors.deadlines;
    const own = cursors[name];
    for (const cursor of [
      '',
      'Marker',
      base64('Marker'),
      base64('{"__proto__":1}'),
      base64(`${Buffer.from(own, 'base64url').toString()}/more`),
      base64("waiting/2026-01-01T00:00:00Z/' or 1=1"),
      base64('\u0000/\u0000/\u0000'),
      ...['1', '2026-02-30T00:00:00.000Z', '2026-01-01'].map((moment) =>
        base64(Buffer.from(own, 'base64url').toString().replace(ANY_MOMENT, moment)),
      ),
      other,
    ]) {
      const answer = await refusal(listed(name, { cursor }));
      expect(answer, JSON.stringify(cursor)).toMatchObject({
        code: 'CATALOG_VALIDATION_FAILED',
        paths: ['/cursor'],
      });
      expect(JSON.stringify(answer)).not.toContain('Marker');
    }
  });

  it.each(lists)('the size of a page of %s is from 1 to 100', async (name) => {
    for (const pageSize of [0, -1, 1.5]) {
      expect(await refusal(listed(name, { pageSize })), String(pageSize)).toMatchObject({
        code: 'CATALOG_VALIDATION_FAILED',
        paths: ['/pageSize'],
      });
    }
    expect(await refusal(listed(name, { pageSize: 101 }))).toMatchObject({
      code: 'CATALOG_LIMIT_EXCEEDED',
    });
    await listed(name, { pageSize: 100 });
  });

  it.each(lists)('Another organization: its %s are as those of no scorecard', async (name) => {
    const other = await world.broken({}, { cards: [scorecardOf('own', [within(HAS_OWNER, 30)])] });
    const asked = (scorecard: string, blueprint = 'service') =>
      refusal(world[name].list(other.admin, { blueprint, scorecard }));

    const missing = await asked('missing');
    expect(missing).toMatchObject(NOT_FOUND);
    expect(await asked('production')).toEqual(missing);
    expect(await asked('production', 'missing')).toMatchObject(NOT_FOUND);
  });
});

describe('The exception of a date (4.5)', () => {
  it('the one that waits or is approved, and not one that is over', async () => {
    const until = inTheFuture(60);
    const tenant = await world.broken({
      waits: NO_OWNER,
      approved: NO_OWNER,
      refused: NO_OWNER,
      ended: NO_OWNER,
      none: NO_OWNER,
    });
    const ana = tenant.person('ana');
    await tenant.ask(ana, { entity: 'waits', until });
    await tenant.approved({ entity: 'approved', until });
    await world.exceptions.reject(eva(tenant), {
      exception: await tenant.ask(ana, { entity: 'refused', until }),
    });
    await tenant.expire(await tenant.ask(ana, { entity: 'ended', until }));

    const { items } = await world.deadlines.list(tenant.person('bob'), PRODUCTION);

    expect(names(items).at(-1), 'it ends the last').toBe('has-owner:approved');
    expect(
      Object.fromEntries(items.map(({ entity, exception }) => [entity.identifier, exception])),
    ).toEqual({
      waits: { state: 'waiting', until },
      approved: { state: 'approved', until },
      refused: undefined,
      ended: undefined,
      none: undefined,
    });
  });

  it('a rule that is passed is never there, also before the loop sees it', async () => {
    const tenant = await world.broken({ api: NO_OWNER, web: NO_OWNER });
    await tenant.write('api', GOOD);

    const { items } = await world.deadlines.list(tenant.admin, PRODUCTION);

    expect(names(items)).toEqual(['has-owner:web']);
  });
});

describe('The dates of an entity (4.5)', () => {
  const ofEntity = (caller: CatalogContext, entity = 'api') =>
    world.deadlines.ofEntity(caller, { ...SERVICE, entity });

  it.each([
    ['one with time left', 10],
    ['one that is late', 40],
  ])('%s', async (_what, daysAgo) => {
    const tenant = await world.broken({ api: NO_OWNER, web: GOOD }, { daysAgo });

    expect(await ofEntity(tenant.person('ana'))).toEqual({
      items: [
        {
          scorecard: 'production',
          rule: 'has-owner',
          since: tenant.since.toISOString(),
          dueAt: daysAfter(tenant.since, 30).toISOString(),
        },
      ],
      canAsk: true,
    });
    expect((await ofEntity(tenant.person('ana'), 'web')).items).toEqual([]);
  });

  it('with an exception: its reason, who asked and who approved it', async () => {
    const tenant = await world.broken();
    const until = inTheFuture(60);
    const id = await tenant.approved({ until });
    const moment = expect.stringMatching(/^\d{4}-\d\d-\d\dT[\d:.]+Z$/) as string;

    const { items } = await ofEntity(tenant.person('bob'));

    expect(items).toEqual([
      {
        scorecard: 'production',
        rule: 'has-owner',
        since: tenant.since.toISOString(),
        dueAt: until,
        exception: {
          id,
          rule: 'has-owner',
          reason: 'We move to another team',
          until,
          state: 'approved',
          askedAt: moment,
          askedBy: { type: 'user', id: 'ana', name: null },
          isPersonKnown: true,
          decidedAt: moment,
          decidedBy: { type: 'user', id: 'eva', name: null },
          canDecide: false,
          canWithdraw: false,
        },
      },
    ]);
  });

  it('the last one that somebody asked for, also when it is over', async () => {
    const tenant = await world.broken();
    const ana = tenant.person('ana');
    const state = async () => (await ofEntity(ana)).items.map(({ exception }) => exception?.state);

    const first = await tenant.ask(ana);
    await world.exceptions.withdraw(ana, { exception: first });
    expect(await state()).toEqual(['withdrawn']);
    const second = await tenant.ask(ana);
    expect(await state()).toEqual(['waiting']);
    await tenant.expire(second);
    await world.owner.query(
      `update catalog_rule_exception set asked_at = now() - interval '3 days'
        where tenant_id = $1 and id = $2`,
      [tenant.tenantId, first],
    );
    expect(await state(), 'its end passed').toEqual(['ended']);
  });

  it.each([
    ['before the loop sees it', false],
    ['after it', true],
  ])('passed with an approved one, %s: the exception and no date', async (_when, isSeen) => {
    const tenant = await world.broken();
    const id = await tenant.approved();
    await tenant.write('api', GOOD);
    if (isSeen) await tenant.settle();

    const { items } = await ofEntity(tenant.person('ana'));

    expect(items).toMatchObject([
      { scorecard: 'production', rule: 'has-owner', exception: { id, state: 'approved' } },
    ]);
    expect(items[0]?.since).toBeUndefined();
    expect(items[0]?.dueAt).toBeUndefined();
  });

  it('says whether the caller can ask: who can edit the entity', async () => {
    const services = { api: NO_OWNER, locked: { ...NO_OWNER, locked: true }, theirs: NO_OWNER };
    const tenant = await world.broken(services, { teams: { theirs: 'platform' } });
    const canAsk = async (principal: NonNullable<CatalogContext['principal']>) => {
      const caller = tenant.person('ana', principal);
      const answers = [];
      for (const entity of Object.keys(services)) {
        answers.push((await ofEntity(caller, entity)).canAsk);
      }
      return answers;
    };

    expect(await canAsk(MEMBER)).toEqual([true, false, false]);
    expect(await canAsk({ ...MEMBER, teams: ['platform'] })).toEqual([true, false, true]);
    expect(await canAsk(ADMIN)).toEqual([true, true, true]);
  });

  it('an entity that is not there, of another organization or that is not seen', async () => {
    const tenant = await world.broken();
    const other = await world.broken({ own: NO_OWNER });

    const missing = await refusal(ofEntity(other.admin, 'missing'));
    expect(missing).toMatchObject(NOT_FOUND);
    expect(await refusal(ofEntity(other.admin, 'api'))).toEqual(missing);
    // For who cannot see an entity, one that is there is as one that is not.
    const zoe = tenant.person('zoe', OUTSIDER);
    expect(await refusal(ofEntity(zoe, 'api'))).toEqual(await refusal(ofEntity(zoe, 'missing')));
  });
});

describe('The exceptions of a scorecard (4.5)', () => {
  const SIX = ['a', 'b', 'c', 'd', 'e', 'f'];

  /** Six, in this order: `a`, `d` and `f` wait, and the others are over or approved. */
  async function withSix(teams: Readonly<Record<string, string>> = {}) {
    const tenant = await world.broken(Object.fromEntries(SIX.map((entity) => [entity, NO_OWNER])), {
      teams,
    });
    const ids: Record<string, string> = {};
    for (const entity of SIX) ids[entity] = await tenant.ask(inTeam(tenant), { entity });
    const of = (entity: string) => ({ exception: ids[entity] ?? '' });
    await world.exceptions.approve(eva(tenant), of('b'));
    await world.exceptions.reject(eva(tenant), of('c'));
    await world.exceptions.withdraw(tenant.person('ana'), of('e'));
    return { tenant, ids };
  }

  it('first the ones that wait, and then the others, the newest at the top', async () => {
    const { tenant, ids } = await withSix();

    const { items, cursor } = await world.exceptions.list(eva(tenant), PRODUCTION);

    expect(cursor).toBeUndefined();
    expect(items.map(({ entity, state }) => [entity.identifier, state])).toEqual([
      ['f', 'waiting'],
      ['d', 'waiting'],
      ['a', 'waiting'],
      ['e', 'withdrawn'],
      ['c', 'rejected'],
      ['b', 'approved'],
    ]);
    expect(items[0]).toMatchObject({
      id: ids['f'],
      rule: 'has-owner',
      reason: 'We move to another team',
      entity: { identifier: 'f', title: 'The f' },
      askedBy: { type: 'user', id: 'ana' },
    });
  });

  it('one whose end passed does not wait any more', async () => {
    const { tenant, ids } = await withSix();
    await tenant.expire(ids['f'] ?? '');

    const { items } = await world.exceptions.list(eva(tenant), PRODUCTION);

    expect(items.map(({ entity, state }) => [entity.identifier, state])).toEqual([
      ['d', 'waiting'],
      ['a', 'waiting'],
      ['e', 'withdrawn'],
      ['c', 'rejected'],
      ['b', 'approved'],
      // It was asked for two days ago.
      ['f', 'ended'],
    ]);
  });

  it.each([1, 2, 4])(
    'page by page, %i in each, when some have the same moment',
    async (pageSize) => {
      const { tenant } = await withSix();
      await world.owner.query(
        `update catalog_rule_exception set asked_at = date_trunc('day', asked_at) where tenant_id = $1`,
        [tenant.tenantId],
      );
      const { items: all } = await world.exceptions.list(eva(tenant), PRODUCTION);
      expect(all).toHaveLength(6);

      const pages = await allPages((cursor) =>
        world.exceptions.list(eva(tenant), {
          ...PRODUCTION,
          pageSize,
          ...(cursor === undefined ? {} : { cursor }),
        }),
      );

      expect(pages.flat()).toEqual(all);
      expect(pages).toHaveLength(Math.ceil(6 / pageSize));
    },
  );

  it('only of the entities that the person can see, and nothing says that there are others', async () => {
    const { tenant } = await withSix({ a: 'platform', b: 'platform' });

    const answer = await exceptionsWith(planOfTeam('platform')).list(eva(tenant), {
      ...PRODUCTION,
      pageSize: 2,
    });

    expect(names(answer.items)).toEqual(['has-owner:a', 'has-owner:b']);
    expect(answer.cursor).toBeUndefined();
    expect((await exceptionsWith(DENIED).list(eva(tenant), PRODUCTION)).items).toEqual([]);
  });

  it('the names of the people, and none for who is not here any more: never an email', async () => {
    const tenant = await world.broken({ api: NO_OWNER, web: NO_OWNER });
    const asked: string[] = [];
    const options = {
      pool: world.app,
      authz,
      readNames: (ctx: CatalogContext, ids: readonly string[]) => {
        expect(ctx.tenantId).toBe(tenant.tenantId);
        asked.push(...ids);
        const known = new Map([
          ['ana', 'Ana Pérez'],
          ['eva', 'Eva Gil'],
        ]);
        return Promise.resolve(new Map([...known].filter(([id]) => ids.includes(id))));
      },
    };
    const bot = tenant.person('bot', MEMBER, {
      type: 'agent',
      onBehalfOf: { type: 'user', id: 'ana' },
    });
    await tenant.ask(tenant.person('gone'));
    await world.exceptions.approve(eva(tenant), {
      exception: await tenant.ask(bot, { entity: 'web' }),
    });

    const { items } = await createRuleExceptionService(options).list(tenant.admin, PRODUCTION);
    const page = await createRuleDeadlineService(options).ofEntity(tenant.admin, {
      ...SERVICE,
      entity: 'web',
    });

    expect(items).toMatchObject([
      { askedBy: { type: 'user', id: 'gone', name: null }, isPersonKnown: true },
      {
        askedBy: { type: 'agent', id: 'bot', name: null },
        askedFor: { type: 'user', id: 'ana', name: 'Ana Pérez' },
        isPersonKnown: true,
        decidedBy: { type: 'user', id: 'eva', name: 'Eva Gil' },
      },
    ]);
    expect(page.items[0]?.exception).toMatchObject({
      askedFor: { name: 'Ana Pérez' },
      decidedBy: { name: 'Eva Gil' },
    });
    expect(asked).toEqual(expect.arrayContaining(['ana', 'eva', 'gone']));
    expect(JSON.stringify([items, page])).not.toContain('@');
  });

  it('says what the caller can do with each one', async () => {
    const tenant = await world.broken({
      theirs: NO_OWNER,
      own: NO_OWNER,
      behind: NO_OWNER,
      approved: NO_OWNER,
      ownApproved: NO_OWNER,
      refused: NO_OWNER,
      ended: NO_OWNER,
    });
    const [ana, me, root] = [tenant.person('ana'), eva(tenant), tenant.person('root', ADMIN)];
    const bot = tenant.person('bot', MEMBER, {
      type: 'agent',
      onBehalfOf: { type: 'user', id: 'eva' },
    });
    await tenant.ask(ana, { entity: 'theirs' });
    await tenant.ask(me, { entity: 'own' });
    await tenant.ask(bot, { entity: 'behind' });
    await tenant.approved({ entity: 'approved' });
    const ownApproved = await tenant.ask(me, { entity: 'ownApproved' });
    await world.exceptions.approve(root, { exception: ownApproved });
    const refused = await tenant.ask(ana, { entity: 'refused' });
    await world.exceptions.reject(me, { exception: refused });
    await tenant.expire(await tenant.ask(ana, { entity: 'ended' }));
    const offers = async (caller: CatalogContext) => {
      const { items } = await world.exceptions.list(caller, PRODUCTION);
      return Object.fromEntries(
        items.map(({ entity, canDecide, canWithdraw }) => [
          entity.identifier,
          [canDecide && 'decide', canWithdraw && 'withdraw'].filter(Boolean).join(),
        ]),
      );
    };

    const over = { refused: '', ended: '' };
    expect(await offers(me)).toEqual({
      ...over,
      theirs: 'decide',
      own: 'withdraw',
      behind: 'withdraw',
      approved: 'decide',
      ownApproved: '',
    });
    expect(await offers(root)).toEqual({
      ...over,
      theirs: 'decide',
      own: 'decide',
      behind: 'decide',
      approved: 'decide',
      ownApproved: 'decide',
    });
    // A machine never decides, also with the role of an administrator.
    expect(await offers(tenant.person('bot', ADMIN, { type: 'agent' }))).toEqual({
      ...over,
      theirs: '',
      own: '',
      behind: 'withdraw',
      approved: '',
      ownApproved: '',
    });
  });
});

describe('How many wait for somebody (4.5)', () => {
  const SECURITY = scorecardOf('security', [within(HAS_OWNER, 30)]);

  /** `ana` asks for three, `eva` for one, and an agent for one that is of `eva`. */
  async function waiting() {
    const services = { a: NO_OWNER, b: NO_OWNER, c: NO_OWNER, d: NO_OWNER };
    const tenant = await world.broken(services, {
      cards: [scorecardOf('production', [within(HAS_OWNER, 30)]), SECURITY],
      teams: { a: 'platform' },
    });
    const ana = inTeam(tenant);
    const bot = tenant.person('bot', MEMBER, {
      type: 'agent',
      onBehalfOf: { type: 'user', id: 'eva' },
    });
    await tenant.ask(ana, { entity: 'a' });
    await tenant.ask(ana, { entity: 'b' });
    await tenant.ask(ana, { entity: 'a', scorecard: 'security' });
    await tenant.ask(eva(tenant), { entity: 'c' });
    await tenant.ask(bot, { entity: 'd' });
    // These do not wait.
    await tenant.approved({ entity: 'b', scorecard: 'security' });
    await tenant.expire(await tenant.ask(ana, { entity: 'c', scorecard: 'security' }));
    return tenant;
  }
  const counts = async (caller: CatalogContext, service = world.exceptions) =>
    Object.fromEntries(
      (await service.waiting(caller, {})).items.map(({ blueprint, scorecard, count }) => [
        `${blueprint}/${scorecard}`,
        count,
      ]),
    );

  it('by scorecard, without the ones that they asked for: only for who decides', async () => {
    const tenant = await waiting();

    expect(await counts(tenant.person('root', ADMIN))).toEqual({
      'service/production': 4,
      'service/security': 1,
    });
    expect(await counts(eva(tenant)), 'neither their own nor for them').toEqual({
      'service/production': 2,
      'service/security': 1,
    });
    expect(await counts(tenant.person('ana', ADMIN))).toEqual({ 'service/production': 2 });
    for (const nobody of [
      tenant.person('bob'),
      tenant.person('bob', MODERATOR_OF_ANOTHER),
      tenant.person('bot', ADMIN, { type: 'agent' }),
    ]) {
      expect(await counts(nobody)).toEqual({});
    }
  });

  it('only of the entities that the person can see, and of their organization', async () => {
    const tenant = await waiting();
    const other = await world.broken();

    expect(
      await counts(tenant.person('root', ADMIN), exceptionsWith(planOfTeam('platform'))),
    ).toEqual({ 'service/production': 1, 'service/security': 1 });
    expect(await counts(tenant.person('root', ADMIN), exceptionsWith(DENIED))).toEqual({});
    expect(await counts(other.person('root', ADMIN))).toEqual({});
  });
});

describe('The plans of the queries (4.5)', () => {
  it('with many rows, no list reads the whole table of the dates or of the exceptions', async () => {
    const MANY = 3000;
    const tenant = await world.broken();
    await tenant.ask(tenant.person('ana'));
    const { tenantId } = tenant;
    // Copies of `api`, of its date and of its exception.
    await world.owner.query(
      `insert into catalog_entity
       select (jsonb_populate_record(e, jsonb_build_object(
                'id', gen_random_uuid(), 'identifier', 'copy-' || n))).*
         from catalog_entity e, generate_series(1, ${String(MANY)}) n
        where e.tenant_id = $1 and e.identifier = 'api'`,
      [tenantId],
    );
    const copies = (table: string, fields: string): string =>
      `insert into ${table}
       select (jsonb_populate_record(d, jsonb_build_object('entity_id', e.id, ${fields}))).*
         from ${table} d
         join catalog_entity e on e.tenant_id = d.tenant_id and e.identifier like 'copy-%'
        where d.tenant_id = $1`;
    await world.owner.query(
      copies(
        'catalog_rule_deadline',
        `'due_at', d.due_at + (row_number() over ()) * interval '1 minute'`,
      ),
      [tenantId],
    );
    await world.owner.query(
      copies(
        'catalog_rule_exception',
        `'id', gen_random_uuid(), 'state', 'rejected', 'decided_at', now(),
         'decided_by_type', 'user', 'decided_by_id', 'eva'`,
      ),
      [tenantId],
    );
    await world.owner.query(
      'analyze catalog_entity, catalog_rule_deadline, catalog_rule_exception',
    );
    const small = await withDates();
    await small.ask(small.person('ana'), { entity: 'a' });

    const { pool, statements } = observedPool(world.app);
    const options = { pool, authz };
    const deadlines = createRuleDeadlineService(options);
    const exceptions = createRuleExceptionService(options);
    for (const [table, read] of [
      ['catalog_rule_deadline', () => deadlines.list(small.admin, PRODUCTION)],
      ['catalog_rule_deadline', () => deadlines.list(small.admin, { ...PRODUCTION, late: true })],
      ['catalog_rule_deadline', () => deadlines.ofEntity(small.admin, { ...SERVICE, entity: 'a' })],
      ['catalog_rule_exception', () => exceptions.list(small.admin, PRODUCTION)],
      ['catalog_rule_exception', () => exceptions.waiting(small.person('root', ADMIN), {})],
    ] as const) {
      statements.length = 0;
      const { items } = await read();
      expect(items.length, 'not vacuous').toBeGreaterThan(0);

      const scans = await scansOf(world.app, small.tenantId, statements, table);

      expect(scans, `${table} is read`).not.toEqual([]);
      expect(scans).not.toContain('Seq Scan');
    }
  }, 60_000);
});
