/**
 * Tasks 4.2 and 4.3 of 057-scorecard-deadlines (design D4, D5 and the Observability contract; spec
 * scorecards, "An exception gives more time"): who asks for more time and takes it back, and who decides.
 * What it does to the dates is in `./rule-exception-effects.int.test.ts`, and the lists in
 * `./rule-deadline-reads.int.test.ts`.
 */
import { randomUUID } from 'node:crypto';

import type { TelemetryTestHarness } from '@tayzu/observability';
import { afterAll, beforeAll, beforeEach, describe, expect, it } from 'vitest';

import { registration } from './__fixtures__/registered-harness.js';
import { authz } from './__fixtures__/authz-test-helpers.js';
import { within } from './__fixtures__/rule-deadlines-helpers.js';
import {
  ADMIN,
  type ExceptionsTenant,
  type ExceptionsWorld,
  inTheFuture,
  MEMBER,
  MODERATOR,
  MODERATOR_OF_ANOTHER,
  openExceptionsWorld,
  OUTSIDER,
} from './__fixtures__/rule-exceptions-helpers.js';
import { GOOD, HAS_LANGUAGE, NO_OWNER } from './__fixtures__/rule-results-helpers.js';
import { condition, refusal, ruleOf } from './__fixtures__/scorecard-helpers.js';
import { finishedLogRecords, sumDataPoints } from './__fixtures__/telemetry-assertions.js';
import type { CatalogContext } from '../domain/context.js';
import { defaultCatalogLimits } from '../domain/limits.js';
import { createRuleExceptionService } from './rule-exceptions.js';

let world: ExceptionsWorld;
let harness: TelemetryTestHarness;

beforeAll(async () => {
  if ('error' in registration) throw registration.error;
  ({ harness } = registration);
  world = await openExceptionsWorld();
}, 60_000);

beforeEach(async () => {
  await harness.reset();
});

afterAll(async () => {
  await world.end();
}, 60_000);

type Action = 'withdraw' | 'approve' | 'reject' | 'revoke';

const NOT_FOUND = { code: 'CATALOG_NOT_FOUND' };
const FORBIDDEN = { code: 'AUTH_FORBIDDEN' };
const CLOSED = { code: 'RULE_EXCEPTION_CLOSED' };
const EXISTS = { code: 'CATALOG_ALREADY_EXISTS' };
const LIMIT = { code: 'CATALOG_LIMIT_EXCEEDED' };
const invalidAt = (path: string) => ({ code: 'CATALOG_VALIDATION_FAILED', paths: [path] });

const run = (action: Action, by: CatalogContext, exception: string) =>
  world.exceptions[action](by, { exception });
const refusedTo = (action: Action, by: CatalogContext, exception: string) =>
  refusal(run(action, by, exception));

/** The states of the tenant, by when each one was asked for. */
const states = async (tenant: ExceptionsTenant): Promise<string[]> =>
  (await tenant.exceptionsStored()).map(({ state }) => state);

/** What each call answered: its state, or the code of its refusal. */
async function outcomes(calls: readonly Promise<{ readonly state: string }>[]): Promise<string[]> {
  const settled = await Promise.allSettled(calls);
  return settled.map((result) =>
    result.status === 'fulfilled'
      ? result.value.state
      : String((result.reason as { code?: unknown }).code),
  );
}

describe('To ask (4.2)', () => {
  it('who can edit the entity asks, and it waits: the date of the rule is the same', async () => {
    const tenant = await world.broken();
    const before = await tenant.dates();
    const until = inTheFuture(60);

    const answer = await world.exceptions.ask(tenant.person('ana'), tenant.request({ until }));

    expect(answer).toEqual({ id: expect.any(String) as string, state: 'waiting' });
    expect(await tenant.exceptionsStored()).toEqual([
      {
        id: answer.id,
        rule: 'has-owner',
        basis: (await tenant.dateOf('production/has-owner:api')).basis,
        reason: 'We move to another team',
        until: new Date(until),
        state: 'waiting',
        asked_by_type: 'user',
        asked_by_id: 'ana',
        asked_for_type: null,
        asked_for_id: null,
        decided_by_type: null,
        decided_by_id: null,
        decided_at: null,
      },
    ]);
    expect(await tenant.dates()).toEqual(before);
  });

  it('one for a rule that is late', async () => {
    const tenant = await world.broken({ api: NO_OWNER }, { daysAgo: 40 });

    await tenant.ask(tenant.person('ana'), { until: inTheFuture(1) });

    expect(await states(tenant)).toEqual(['waiting']);
  });

  it.each([
    ['a rule that is passed', { entity: 'web' }],
    ['a rule that is not passed, with no deadline', { entity: 'bare', rule: 'has-language' }],
    ['a rule that does not exist', { rule: 'missing' }],
  ])('%s has no date, so there is nothing to ask', async (_what, overrides) => {
    const tenant = await world.broken({ api: NO_OWNER, web: GOOD, bare: {} });

    const call = world.exceptions.ask(tenant.person('ana'), tenant.request(overrides));

    expect(await refusal(call)).toMatchObject(invalidAt('/rule'));
    expect(await states(tenant)).toEqual([]);
  });

  it.each([
    ['in the past', 40, () => inTheFuture(-1)],
    ['the past, for a rule that has time', 10, () => inTheFuture(-1)],
    // The rule has 20 days left.
    ['before the date of the rule', 10, () => inTheFuture(19)],
    ['over 365 days', 10, () => inTheFuture(366)],
    ['with no zone', 10, () => inTheFuture(60).replace('Z', '')],
    ['only a day', 10, () => inTheFuture(60).slice(0, 10)],
  ])('an end that is %s is refused', async (_what, daysAgo, until) => {
    const tenant = await world.broken({ api: NO_OWNER }, { daysAgo });

    const call = world.exceptions.ask(tenant.person('ana'), tenant.request({ until: until() }));

    expect(await refusal(call)).toMatchObject(invalidAt('/until'));
    expect(await states(tenant)).toEqual([]);
  });

  it('the same date that the rule has is no more time', async () => {
    const tenant = await world.broken();
    const { due_at: due } = await tenant.dateOf('production/has-owner:api');

    const call = world.exceptions.ask(
      tenant.person('ana'),
      tenant.request({ until: due.toISOString() }),
    );

    expect(await refusal(call)).toMatchObject(invalidAt('/until'));
  });

  it.each([
    ['nothing', ''],
    ['1,001 characters', `Marker ${'x'.repeat(994)}`],
    ['a NUL', 'Marker \u0000'],
    ['a hidden character', 'Marker\u200b text'],
  ])('a reason with %s is refused, and is not in the answer', async (_what, reason) => {
    const tenant = await world.broken();

    const answer = await refusal(
      world.exceptions.ask(tenant.person('ana'), tenant.request({ reason })),
    );

    expect(answer).toMatchObject(invalidAt('/reason'));
    expect(JSON.stringify(answer)).not.toContain('Marker');
    expect(await states(tenant)).toEqual([]);
  });

  it('a second one, while one waits and while one is approved', async () => {
    const tenant = await world.broken();
    const again = (id: string) =>
      refusal(world.exceptions.ask(tenant.person(id), tenant.request({ until: inTheFuture(90) })));
    const first = await tenant.ask(tenant.person('ana'));

    expect(await again('ana')).toMatchObject(EXISTS);
    expect(await again('bob')).toMatchObject(EXISTS);
    await run('approve', tenant.person('eva', MODERATOR), first);
    expect(await again('bob')).toMatchObject(EXISTS);

    expect(await states(tenant)).toEqual(['approved']);
  });

  it('after one that is refused, taken back by who asked, or taken back by a moderator', async () => {
    const tenant = await world.broken();
    const ana = tenant.person('ana');
    const eva = tenant.person('eva', MODERATOR);

    await run('reject', eva, await tenant.ask(ana));
    await run('withdraw', ana, await tenant.ask(ana));
    const approved = await tenant.ask(ana);
    await run('approve', eva, approved);
    await run('revoke', eva, approved);
    await tenant.ask(ana);

    expect(await states(tenant)).toEqual(['rejected', 'withdrawn', 'revoked', 'waiting']);
  });

  it.each(['waiting', 'approved'] as const)(
    'one that was %s ends at its end, is written so, and somebody can ask again',
    async (state) => {
      const tenant = await world.broken();
      const ended =
        state === 'approved' ? await tenant.approved() : await tenant.ask(tenant.person('ana'));
      await tenant.expire(ended);

      const next = await tenant.ask(tenant.person('bob'));

      expect(
        (await tenant.exceptionsStored()).map(({ id, state: stored }) => [id, stored]),
      ).toEqual([
        [ended, 'ended'],
        [next, 'waiting'],
      ]);
    },
  );

  it('two people at the same time for the same rule: one wins', async () => {
    const tenant = await world.broken();

    const answers = await outcomes(
      ['ana', 'bob', 'eva'].map((id) => world.exceptions.ask(tenant.person(id), tenant.request())),
    );

    expect(answers.sort()).toEqual(['CATALOG_ALREADY_EXISTS', 'CATALOG_ALREADY_EXISTS', 'waiting']);
    expect(await states(tenant)).toEqual(['waiting']);
  });
});

describe('Who asks (4.2)', () => {
  const services = {
    api: NO_OWNER,
    locked: { ...NO_OWNER, locked: true },
    theirs: NO_OWNER,
  };
  const teams = { theirs: 'platform' };

  it('who cannot edit the entity: a locked one, and one of another team', async () => {
    const tenant = await world.broken(services, { teams });

    for (const entity of ['locked', 'theirs']) {
      const call = world.exceptions.ask(tenant.person('ana'), tenant.request({ entity }));
      expect(await refusal(call), entity).toMatchObject(FORBIDDEN);
    }
    expect(await states(tenant)).toEqual([]);

    // An administrator edits a locked one, and the team its own.
    await tenant.ask(tenant.person('root', ADMIN), { entity: 'locked' });
    await tenant.ask(tenant.person('ana', { ...MEMBER, teams: ['platform'] }), {
      entity: 'theirs',
    });
    expect(await states(tenant)).toEqual(['waiting', 'waiting']);
  });

  it('Another organization: the answer is the same as for one that does not exist', async () => {
    const mine = await world.broken({ other: NO_OWNER });
    const theirs = await world.broken({ api: NO_OWNER });
    const asked = (overrides: Record<string, unknown>) =>
      refusal(world.exceptions.ask(mine.person('ana', ADMIN), mine.request(overrides)));

    const missing = await asked({ entity: 'missing' });

    expect(missing).toMatchObject(NOT_FOUND);
    expect(await asked({ entity: 'api' })).toEqual(missing);
    // For who cannot see an entity, one that is there is as one that is not.
    const hidden = (entity: string) =>
      refusal(world.exceptions.ask(theirs.person('zoe', OUTSIDER), theirs.request({ entity })));
    expect(await hidden('api')).toEqual(await hidden('missing'));
    expect(await states(theirs)).toEqual([]);
  });

  it('a scorecard that does not exist', async () => {
    const tenant = await world.broken();
    const call = world.exceptions.ask(
      tenant.person('ana'),
      tenant.request({ scorecard: 'missing' }),
    );

    expect(await refusal(call)).toMatchObject(NOT_FOUND);
  });

  it('an agent asks as a person does, and says for whom when it knows', async () => {
    const tenant = await world.broken({ api: NO_OWNER, web: NO_OWNER, app: NO_OWNER });
    const alone = tenant.person('bot', MEMBER, { type: 'agent' });
    const forAna = tenant.person('bot', MEMBER, {
      type: 'agent',
      onBehalfOf: { type: 'user', id: 'ana' },
    });

    await tenant.ask(alone, { entity: 'api' });
    await tenant.ask(forAna, { entity: 'web' });
    await tenant.ask(tenant.person('ana'), { entity: 'app' });

    const bot = { asked_by_type: 'agent', asked_by_id: 'bot' };
    expect(await tenant.exceptionsStored()).toMatchObject([
      { ...bot, asked_for_type: null, asked_for_id: null },
      { ...bot, asked_for_type: 'user', asked_for_id: 'ana' },
      { asked_by_type: 'user', asked_by_id: 'ana', asked_for_type: null, asked_for_id: null },
    ]);
    // The page says when nobody knows who is behind.
    const known = async (entity: string) => {
      const input = { blueprint: 'service', entity };
      const { items } = await world.deadlines.ofEntity(tenant.person('eva'), input);
      return items.map(({ exception }) => exception?.isPersonKnown);
    };
    expect(await known('api')).toEqual([false]);
    expect(await known('web')).toEqual([true]);
    expect(await known('app')).toEqual([true]);
  });
});

describe('How many wait (4.2)', () => {
  const withLimits = (maxWaitingPerAsker: number, maxWaiting: number) =>
    createRuleExceptionService({
      pool: world.app,
      authz,
      limits: {
        ...defaultCatalogLimits,
        ruleException: { maxWaitingPerAsker, maxWaiting, maxDays: 365 },
      },
    });
  const FOUR = { a: NO_OWNER, b: NO_OWNER, c: NO_OWNER, d: NO_OWNER };

  it('of one person: the ones that wait, and not the approved ones', async () => {
    const tenant = await world.broken(FOUR);
    const limited = withLimits(2, 100);
    const ask = (by: CatalogContext, entity: string) => limited.ask(by, tenant.request({ entity }));
    const ana = tenant.person('ana');
    const first = await ask(ana, 'a');
    await ask(ana, 'b');

    expect(await refusal(ask(ana, 'c'))).toMatchObject(LIMIT);
    // Another person has their own, and so has a machine with the same id.
    await ask(tenant.person('bob'), 'c');
    await ask(tenant.person('ana', MEMBER, { type: 'agent' }), 'd');
    await limited.withdraw(ana, { exception: first.id });
    await run('approve', tenant.person('eva', MODERATOR), (await ask(ana, 'a')).id);

    expect(await states(tenant)).toEqual([
      'withdrawn',
      'waiting',
      'waiting',
      'waiting',
      'approved',
    ]);
  });

  it('of an organization, whoever asks', async () => {
    const tenant = await world.broken(FOUR);
    const other = await world.broken(FOUR);
    const limited = withLimits(100, 2);
    const ask = (of: ExceptionsTenant, by: string, entity: string) =>
      limited.ask(of.person(by), of.request({ entity }));
    const first = await ask(tenant, 'ana', 'a');
    await ask(tenant, 'bob', 'b');

    expect(await refusal(ask(tenant, 'eva', 'c'))).toMatchObject(LIMIT);
    await ask(other, 'eva', 'c');
    await run('reject', tenant.person('eva', MODERATOR), first.id);
    await ask(tenant, 'eva', 'c');

    expect(await states(tenant)).toEqual(['rejected', 'waiting', 'waiting']);
  });

  it.each([
    ['of one person', 1, 100],
    ['of an organization', 100, 1],
  ])('two at the same time do not pass the limit %s', async (_what, perAsker, all) => {
    const tenant = await world.broken(FOUR);
    const limited = withLimits(perAsker, all);

    const answers = await outcomes(
      ['a', 'b', 'c'].map((entity) =>
        limited.ask(tenant.person('ana'), tenant.request({ entity })),
      ),
    );

    expect(answers.sort()).toEqual(['CATALOG_LIMIT_EXCEEDED', 'CATALOG_LIMIT_EXCEEDED', 'waiting']);
    expect(await states(tenant)).toEqual(['waiting']);
  });
});

describe('To take back one that waits (4.2)', () => {
  it('who asked does it, once, and nothing changes in the dates', async () => {
    const tenant = await world.broken();
    const before = await tenant.dates();
    const ana = tenant.person('ana');
    const id = await tenant.ask(ana);

    expect(await run('withdraw', ana, id)).toEqual({ id, state: 'withdrawn' });
    expect(await refusedTo('withdraw', ana, id)).toMatchObject(CLOSED);

    expect(await states(tenant)).toEqual(['withdrawn']);
    expect(await tenant.dates()).toEqual(before);
  });

  it('nobody else: an administrator, another member, and a machine with the same id', async () => {
    const tenant = await world.broken();
    const id = await tenant.ask(tenant.person('ana'));

    for (const other of [
      tenant.person('root', ADMIN),
      tenant.person('eva', MODERATOR),
      tenant.person('bob'),
      tenant.person('ana', MEMBER, { type: 'agent' }),
    ]) {
      expect(await refusedTo('withdraw', other, id), other.actor.id).toMatchObject(FORBIDDEN);
    }
    expect(await states(tenant)).toEqual(['waiting']);
  });

  it('one of an agent: the agent, or the person for whom it says that it asked', async () => {
    const tenant = await world.broken();
    const bot = tenant.person('bot', MEMBER, {
      type: 'agent',
      onBehalfOf: { type: 'user', id: 'ana' },
    });

    await run('withdraw', tenant.person('ana'), await tenant.ask(bot));
    await run('withdraw', bot, await tenant.ask(bot));

    expect(await states(tenant)).toEqual(['withdrawn', 'withdrawn']);
  });

  it('one that is approved, and one whose end passed, are not theirs to take back', async () => {
    const tenant = await world.broken({ api: NO_OWNER, web: NO_OWNER });
    const ana = tenant.person('ana');
    const approved = await tenant.approved();
    const ended = await tenant.ask(ana, { entity: 'web' });
    await tenant.expire(ended);

    expect(await refusedTo('withdraw', ana, approved)).toMatchObject(CLOSED);
    expect(await refusedTo('withdraw', ana, ended)).toMatchObject(CLOSED);
    expect(await tenant.stateOf(approved)).toBe('approved');
  });
});

describe('Who decides (4.3)', () => {
  it.each([
    ['an administrator', ADMIN],
    ['a moderator of the blueprint', MODERATOR],
  ])('%s approves, refuses and takes back what others asked', async (_who, principal) => {
    const tenant = await world.broken({ api: NO_OWNER, web: NO_OWNER });
    const eva = tenant.person('eva', principal);
    const [api, web] = [
      await tenant.ask(tenant.person('ana')),
      await tenant.ask(tenant.person('ana'), { entity: 'web' }),
    ];

    expect(await run('approve', eva, api)).toEqual({ id: api, state: 'approved' });
    expect(await run('reject', eva, web)).toEqual({ id: web, state: 'rejected' });
    const decided = {
      decided_by_type: 'user',
      decided_by_id: 'eva',
      decided_at: expect.any(Date) as Date,
    };
    expect(await tenant.exceptionsStored()).toMatchObject([
      { id: api, state: 'approved', ...decided },
      { id: web, state: 'rejected', ...decided },
    ]);
    expect(await run('revoke', eva, api)).toEqual({ id: api, state: 'revoked' });
  });

  it('Their own: an administrator or a moderator that asked cannot, and nothing changes', async () => {
    for (const principal of [ADMIN, MODERATOR]) {
      const tenant = await world.broken();
      const before = await tenant.dates();
      const eva = tenant.person('eva', principal);
      const id = await tenant.ask(eva);

      expect(await refusedTo('approve', eva, id)).toMatchObject(FORBIDDEN);
      expect(await refusedTo('reject', eva, id)).toMatchObject(FORBIDDEN);

      expect(await states(tenant)).toEqual(['waiting']);
      expect(await tenant.dates()).toEqual(before);
    }
  });

  it('Their own: an administrator for whom an agent says that it asked cannot', async () => {
    const tenant = await world.broken();
    const eva = tenant.person('eva', ADMIN);
    const id = await tenant.ask(
      tenant.person('bot', MEMBER, { type: 'agent', onBehalfOf: { type: 'user', id: 'eva' } }),
    );

    expect(await refusedTo('approve', eva, id)).toMatchObject(FORBIDDEN);
    expect(await refusedTo('reject', eva, id)).toMatchObject(FORBIDDEN);
    await run('approve', tenant.person('root', ADMIN), id);
    expect(await refusedTo('revoke', eva, id)).toMatchObject(FORBIDDEN);

    expect(await states(tenant)).toEqual(['approved']);
  });

  it('nobody that is not a person, also with the role and for a person', async () => {
    const tenant = await world.broken();
    const id = await tenant.ask(tenant.person('ana'));
    const machines = (['agent', 'integration'] as const).flatMap((type) => [
      tenant.person('bot', ADMIN, { type }),
      tenant.person('bot', MODERATOR, { type, onBehalfOf: { type: 'user', id: 'eva' } }),
    ]);

    for (const machine of machines) {
      for (const action of ['approve', 'reject'] as const) {
        expect(await refusedTo(action, machine, id), action).toMatchObject(FORBIDDEN);
      }
    }
    await run('approve', tenant.person('eva', MODERATOR), id);
    for (const machine of machines) {
      expect(await refusedTo('revoke', machine, id)).toMatchObject(FORBIDDEN);
    }
    expect(await states(tenant)).toEqual(['approved']);
  });

  it.each([
    ['a moderator of another blueprint', MODERATOR_OF_ANOTHER],
    ['a member', MEMBER],
  ])('not %s, who sees the entity', async (_who, principal) => {
    const tenant = await world.broken();
    const other = tenant.person('bob', principal);
    const id = await tenant.ask(tenant.person('ana'));

    expect(await refusedTo('approve', other, id)).toMatchObject(FORBIDDEN);
    expect(await refusedTo('reject', other, id)).toMatchObject(FORBIDDEN);
    await run('approve', tenant.person('eva', MODERATOR), id);
    expect(await refusedTo('revoke', other, id)).toMatchObject(FORBIDDEN);
    expect(await states(tenant)).toEqual(['approved']);
  });

  it('a role that somebody lost does not count', async () => {
    const tenant = await world.broken();
    const id = await tenant.ask(tenant.person('ana'));
    await run('approve', tenant.person('eva', MODERATOR), id);

    expect(await refusedTo('revoke', tenant.person('eva', MEMBER), id)).toMatchObject(FORBIDDEN);
  });

  it('an id that is unknown, malformed, of another organization or of an entity that is not seen', async () => {
    const mine = await world.broken();
    const theirs = await world.broken();
    const foreign = await theirs.ask(theirs.person('ana'));
    const hidden = await mine.ask(mine.person('ana'));

    for (const action of ['withdraw', 'approve', 'reject', 'revoke'] as const) {
      const root = mine.person('root', ADMIN);
      const unknown = await refusedTo(action, root, randomUUID());
      expect(unknown, action).toMatchObject(NOT_FOUND);
      for (const id of ['', 'not-an-id', `${foreign}\n`, "' or 1=1", '\u0000', foreign]) {
        expect(await refusedTo(action, root, id), `${action} ${id}`).toEqual(unknown);
      }
      expect(await refusedTo(action, mine.person('zoe', OUTSIDER), hidden), action).toEqual(
        unknown,
      );
    }
    expect(await states(theirs)).toEqual(['waiting']);
    expect(await states(mine)).toEqual(['waiting']);
  });
});

describe('What is decided (4.3)', () => {
  it('two people at the same time: one wins, and the other sees that it is over', async () => {
    for (const second of ['approve', 'reject'] as const) {
      const tenant = await world.broken();
      const id = await tenant.ask(tenant.person('ana'));

      const answers = await outcomes([
        run('approve', tenant.person('eva', MODERATOR), id),
        run(second, tenant.person('root', ADMIN), id),
      ]);

      const [won, ...others] = answers.filter((answer) => answer !== CLOSED.code);
      expect(answers, second).toContain(CLOSED.code);
      expect(others, second).toEqual([]);
      expect(await states(tenant), second).toEqual([won]);
    }
  });

  it('Another request: it was taken back and asked again, and the approval names the first', async () => {
    const tenant = await world.broken();
    const before = await tenant.dates();
    const ana = tenant.person('ana');
    const read = await tenant.ask(ana, { until: inTheFuture(27) });
    await run('withdraw', ana, read);
    const another = await tenant.ask(ana, { until: inTheFuture(364) });

    expect(await refusedTo('approve', tenant.person('eva', MODERATOR), read)).toMatchObject(CLOSED);

    expect(await tenant.stateOf(read)).toBe('withdrawn');
    expect(await tenant.stateOf(another)).toBe('waiting');
    expect(await tenant.dates()).toEqual(before);
  });

  it('Asked and taken back again and again: only the last one that nobody decided stays', async () => {
    const tenant = await world.broken();
    const ana = tenant.person('ana');
    const eva = tenant.person('eva', MODERATOR);
    const decided = await tenant.ask(ana);
    await run('reject', eva, decided);
    for (let count = 0; count < 3; count += 1) await run('withdraw', ana, await tenant.ask(ana));

    const last = await tenant.ask(ana);

    expect(await states(tenant)).toEqual(['rejected', 'withdrawn', 'waiting']);
    expect(await tenant.stateOf(decided)).toBe('rejected');
    expect(await tenant.stateOf(last)).toBe('waiting');
  });

  it('while somebody else has the dates for long, it says to try again', async () => {
    const tenant = await world.broken();
    const client = await world.app.connect();
    try {
      await client.query('begin');
      await client.query(`select set_config('app.tenant_id', $1, true)`, [tenant.tenantId]);
      await client.query(
        'select 1 from catalog_rule_deadline_cursor where tenant_id = $1 for update',
        [tenant.tenantId],
      );

      expect(await refusal(tenant.ask(tenant.person('ana')))).toMatchObject({
        code: 'CATALOG_VERSION_CONFLICT',
      });
    } finally {
      await client.query('rollback');
      client.release();
    }
    expect(await states(tenant)).toEqual([]);
  }, 20_000);

  it.each([
    ['refused', 'reject'],
    ['taken back by who asked', 'withdraw'],
  ] as const)('one that was %s cannot be decided', async (_what, action) => {
    const tenant = await world.broken();
    const ana = tenant.person('ana');
    const eva = tenant.person('eva', MODERATOR);
    const id = await tenant.ask(ana);
    const { state } = await run(action, action === 'withdraw' ? ana : eva, id);

    for (const next of ['approve', 'reject', 'revoke'] as const) {
      expect(await refusedTo(next, eva, id), next).toMatchObject(CLOSED);
    }
    expect(await tenant.stateOf(id)).toBe(state);
  });

  it('one whose end passed cannot be decided, nor taken back', async () => {
    const tenant = await world.broken({ api: NO_OWNER, web: NO_OWNER });
    const eva = tenant.person('eva', MODERATOR);
    const waited = await tenant.ask(tenant.person('ana'), { entity: 'web' });
    const approved = await tenant.approved();
    await tenant.expire(waited);
    await tenant.expire(approved);

    expect(await refusedTo('approve', eva, waited)).toMatchObject(CLOSED);
    expect(await refusedTo('reject', eva, waited)).toMatchObject(CLOSED);
    expect(await refusedTo('revoke', eva, approved)).toMatchObject(CLOSED);
  });

  it.each([
    ['before the loop saw it', false],
    ['after it', true],
  ])('the query of the rule changed, %s: it was of the rule as it was', async (_when, isSeen) => {
    const tenant = await world.broken();
    const id = await tenant.ask(tenant.person('ana'));
    const other = ruleOf(
      'has-owner',
      'Silver',
      condition('owner', 'isNotEmpty'),
      condition('tier', 'isNotEmpty'),
    );
    await tenant.edit('production', { rules: [within(other, 30, [7, 1]), HAS_LANGUAGE] });
    if (isSeen) await tenant.settle();
    const before = await tenant.dates();

    expect(await refusedTo('approve', tenant.person('eva', MODERATOR), id)).toMatchObject(CLOSED);

    expect(await tenant.stateOf(id)).not.toBe('approved');
    expect(await tenant.dates()).toEqual(before);
  });

  it('the rule is passed: there is nothing to approve', async () => {
    const tenant = await world.broken();
    const id = await tenant.ask(tenant.person('ana'));
    await tenant.write('api', GOOD);
    await tenant.settle();

    expect(await refusedTo('approve', tenant.person('eva', MODERATOR), id)).toMatchObject(CLOSED);

    expect(await tenant.dates()).toEqual({});
  });

  it('only one that is approved is taken back, once, and never by who asked', async () => {
    const tenant = await world.broken();
    const ana = tenant.person('ana', ADMIN);
    const eva = tenant.person('eva', MODERATOR);
    const id = await tenant.ask(ana);

    expect(await refusedTo('revoke', eva, id)).toMatchObject(CLOSED);
    await run('approve', eva, id);
    expect(await refusedTo('approve', eva, id)).toMatchObject(CLOSED);
    expect(await refusedTo('reject', eva, id)).toMatchObject(CLOSED);
    expect(await refusedTo('revoke', ana, id)).toMatchObject(FORBIDDEN);
    expect(await states(tenant)).toEqual(['approved']);
    // Another one than who approved it.
    await run('revoke', tenant.person('root', ADMIN), id);
    expect(await refusedTo('revoke', eva, id)).toMatchObject(CLOSED);
    expect(await states(tenant)).toEqual(['revoked']);
  });
});

describe('What is written of each action (4.2, 4.3)', () => {
  const REASON = 'Marker of a reason';
  const COUNTER = 'tayzu.catalog.rule_exceptions';
  const OUTCOME = 'tayzu.catalog.rule_exceptions.outcome';
  const PREFIX = 'tayzu.catalog.rule_exception';

  it('the audit log has the ids, the end and who, the counter the outcome, and nothing the reason', async () => {
    const tenant = await world.broken();
    const until = inTheFuture(60);
    const bot = tenant.person('bot', MEMBER, {
      type: 'agent',
      onBehalfOf: { type: 'user', id: 'ana' },
    });
    const eva = tenant.person('eva', MODERATOR);
    const ask = () => tenant.ask(bot, { reason: REASON, until });
    const { rows } = await world.owner.query<{ entity_id: string; scorecard_id: string }>(
      'select entity_id, scorecard_id from catalog_rule_deadline where tenant_id = $1',
      [tenant.tenantId],
    );
    const [place] = rows;
    if (place === undefined) throw new Error('the rule has no date');
    await harness.reset();

    const first = await ask();
    await run('withdraw', bot, first);
    const rejected = await ask();
    await run('reject', eva, rejected);
    const approved = await ask();
    await run('approve', eva, approved);
    await run('revoke', eva, approved);
    // A refusal is neither an action nor an outcome.
    await refusedTo('approve', eva, first);
    await refusedTo('approve', tenant.person('bob'), approved);

    await harness.forceFlush();
    const audits = finishedLogRecords(harness.logExporter, 'catalog.audit.mutation').map(
      ({ attributes }) => attributes,
    );
    const by = (type: string, id: string) => ({ 'tayzu.actor.type': type, 'tayzu.actor.id': id });
    const ofBot = {
      ...by('agent', 'bot'),
      'tayzu.actor.on_behalf_of.type': 'user',
      'tayzu.actor.on_behalf_of.id': 'ana',
    };
    const ofEva = by('user', 'eva');
    const row = (exception: string, state: string, who: object) => ({
      ...who,
      'tayzu.tenant.id': tenant.tenantId,
      'tayzu.catalog.resource.kind': 'rule_exception',
      'tayzu.catalog.resource.identifier': exception,
      'tayzu.catalog.blueprint.identifier': 'service',
      [`${PREFIX}.state`]: state,
      [`${PREFIX}.until`]: until,
      [`${PREFIX}.entity.id`]: place.entity_id,
      [`${PREFIX}.scorecard.id`]: place.scorecard_id,
      [`${PREFIX}.asked_by.type`]: 'agent',
      [`${PREFIX}.asked_by.id`]: 'bot',
    });
    expect(audits).toMatchObject([
      row(first, 'waiting', ofBot),
      row(first, 'withdrawn', ofBot),
      row(rejected, 'waiting', ofBot),
      row(rejected, 'rejected', ofEva),
      row(approved, 'waiting', ofBot),
      row(approved, 'approved', ofEva),
      row(approved, 'revoked', ofEva),
    ]);

    const counted = sumDataPoints(harness.metricExporter, COUNTER);
    expect(counted).toHaveLength(5);
    expect(counted).toEqual(
      expect.arrayContaining(
        [
          ['requested', 3],
          ['withdrawn', 1],
          ['rejected', 1],
          ['approved', 1],
          ['revoked', 1],
        ].map(([outcome, value]) => ({ attributes: { [OUTCOME]: outcome }, value })),
      ),
    );

    const signals = JSON.stringify([
      harness.spanExporter.getFinishedSpans().map(({ name, attributes, events, status }) => ({
        name,
        attributes,
        events,
        status,
      })),
      harness.logExporter
        .getFinishedLogRecords()
        .map(({ body, attributes }) => ({ body, attributes })),
      counted,
    ]);
    expect(signals, 'not vacuous').toContain('catalog.rule_exception.approve');
    expect(signals).not.toContain(REASON);
    // Nor is it in an event of the catalog.
    const { rows: events } = await world.owner.query(
      'select * from catalog_change_event where tenant_id = $1',
      [tenant.tenantId],
    );
    expect(events).not.toEqual([]);
    expect(JSON.stringify(events)).not.toContain(REASON);
  });
});
