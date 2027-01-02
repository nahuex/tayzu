/**
 * Task 2.3 of 015-platform-admin-audit-log (design D3): what the record of a workflow has of its
 * definition. What somebody wrote by hand in a webhook can be a token, so it is hidden.
 *
 * > **A token in a webhook**: WHEN an administrator writes a token by hand in a header of a workflow
 * > THEN the record says that the header changed, and does not have what it says
 */
import { describe, expect, it } from 'vitest';

import {
  changed,
  DEPLOY,
  fullDefinition,
  graph,
  type Json,
  link,
  MARKER,
  oneWebhook,
  trigger,
  webhook,
} from './__fixtures__/definition.js';
import { parseDefinition } from './parse.js';
import { toRecorded } from './recorded.js';

const HIDDEN = { hidden: true };
const CHANGED = { hidden: true, changed: true };
const HOST = 'hooks.example.com';
const ADDRESS = `https://${HOST}/`;
const HOOK = '/nodes/1/config';
const VARIABLES = '/nodes/1/variables';

/** The record of a definition that can be stored, once it is known that nothing given changed. */
function recorded(definition: Json, previous?: Json): Json {
  const given = [definition, previous].filter((one) => one !== undefined);
  for (const one of given) parseDefinition(one);
  const before = structuredClone(given);
  const result = previous === undefined ? toRecorded(definition) : toRecorded(definition, previous);
  expect(given).toEqual(before);
  return result as Json;
}

/** The webhook `hook` after a trigger, with these variables. */
function hook(config: Json, variables?: Json): Json {
  const definition = oneWebhook(config);
  return variables === undefined ? definition : changed(definition, VARIABLES, variables);
}

/** What the record has of the webhook of `hook`. */
function nodeOf(record: Json): { readonly config: Json; readonly variables?: Json } {
  return (record['nodes'] as readonly { config: Json; variables?: Json }[])[1] ?? { config: {} };
}
const configOf = (definition: Json, previous?: Json): Json =>
  nodeOf(recorded(definition, previous)).config;

describe('What is hidden (015 task 2.3; design D3)', () => {
  it('what is written by hand in the webhooks, and the rest of the definition is the same', () => {
    const definition = fullDefinition();
    const parts: readonly [string, unknown][] = [
      [`${DEPLOY}/url`, { ...HIDDEN, host: 'deploy.example.com', secrets: ['URL_KEY'] }],
      [`${DEPLOY}/headers`, { Authorization: { ...HIDDEN, secrets: ['deploy-token'] } }],
      [`${DEPLOY}/body`, { count: HIDDEN, list: [HIDDEN, HIDDEN, HIDDEN, HIDDEN] }],
      ['/nodes/4/variables', { link: HIDDEN }],
      ['/nodes/6/config/url', { ...HIDDEN, host: HOST }],
    ];
    const expected = parts.reduce(
      (whole, [pointer, value]) => changed(whole, pointer, value),
      definition,
    );

    expect(recorded(definition)).toEqual(expected);
  });

  it('each value of the body, and its names and its lists stay', () => {
    const body = {
      text: 'a',
      number: 0,
      no: false,
      nothing: null,
      none: [],
      empty: {},
      deep: [{ list: [[1, 'b']] }, 'c'],
    };

    expect(configOf(hook({ body }))['body']).toEqual({
      text: HIDDEN,
      number: HIDDEN,
      no: HIDDEN,
      nothing: HIDDEN,
      none: [],
      empty: {},
      deep: [{ list: [[HIDDEN, HIDDEN]] }, HIDDEN],
    });
  });

  it.each([['a text'], [7], [null]])('a body that is %j alone', (body) => {
    expect(configOf(hook({ body }))['body']).toEqual(HIDDEN);
  });

  it('each link, and each value of the variables at any depth', () => {
    const links = ['https://ci.example.com/1', 'https://ci.example.com/2'];
    const { config, variables } = nodeOf(
      recorded(hook({ links }, { link: 'x', more: { list: [1, '{{ .result.id }}'] } })),
    );

    expect(config['links']).toEqual([HIDDEN, HIDDEN]);
    expect(variables).toEqual({ link: HIDDEN, more: { list: [HIDDEN, HIDDEN] } });
  });

  it.each([
    ['alone', 'https://hooks.example.com', 'hooks.example.com'],
    ['with its port', 'https://Hooks.Example.com:443/a', 'Hooks.Example.com'],
    ['before a query', 'https://hooks.example.com?a=b', 'hooks.example.com'],
    ['that is an address', 'https://[2606:4700::1111]/a', '[2606:4700::1111]'],
    [
      'and another one in its query',
      'https://a.example.com/?to=https://b.example.com/',
      'a.example.com',
    ],
  ])('the address keeps its host, %s', (_what, url, host) => {
    expect(configOf(hook({ url }))['url']).toEqual({ ...HIDDEN, host });
  });

  it('no literal of any part is in the record', () => {
    const marked = (place: string) => `${MARKER}-${place}`;
    const definition = hook(
      {
        url: `${ADDRESS}${marked('path')}/{{ "${marked('jq-of-url')}" }}?key=${marked('query')}`,
        headers: { Authorization: `Bearer ${marked('header')}{{ .secrets.TOKEN }}` },
        body: {
          password: marked('value'),
          deep: [{ list: [[marked('depth')]] }],
          jq: `{{ .outputs.trigger.name + "${marked('jq-of-body')}" }}`,
        },
        links: [`https://ci.example.com/${marked('link')}`],
      },
      { link: marked('variable'), deep: { list: [`{{ "${marked('jq-of-variable')}" }}`] } },
    );
    const other = hook({ url: ADDRESS, headers: { Authorization: marked('old') } });

    for (const record of [recorded(definition), recorded(definition, other)]) {
      expect(JSON.stringify(record)).not.toContain(MARKER);
      expect(nodeOf(record).config).toMatchObject({
        url: { hidden: true, host: HOST },
        headers: { Authorization: { hidden: true, secrets: ['TOKEN'] } },
        body: { password: { hidden: true } },
      });
    }
    expect(JSON.stringify(recorded(other, definition))).not.toContain(MARKER);
  });
});

describe('The names of the secrets (015 task 2.3; design D3)', () => {
  it('in order and once each, in both ways of writing them', () => {
    const body = {
      many: '{{ .secrets.BETA }}{{ .secrets["ALPHA"] }}-{{.secrets.BETA}}{{ .secrets["a-key"] }}',
      one: ['{{ .secrets.BETA }}'],
      none: 'BETA',
    };

    expect(configOf(hook({ body }))['body']).toEqual({
      many: { ...HIDDEN, secrets: ['ALPHA', 'BETA', 'a-key'] },
      one: [{ ...HIDDEN, secrets: ['BETA'] }],
      none: HIDDEN,
    });
  });

  it('a field of an output that is called `secrets` is not one', () => {
    const body = '{{ .outputs.trigger.secrets.NAME }}';
    expect(configOf(hook({ body }))['body']).toEqual(HIDDEN);
  });
});

describe('What changed (015 task 2.3; spec "A token in a webhook")', () => {
  const config = {
    url: `${ADDRESS}a`,
    headers: { Authorization: 'Bearer {{ .secrets.TOKEN }}', Accept: 'text/plain' },
    body: { list: ['a', 1], note: 'b' },
    links: ['https://ci.example.com/1', 'https://ci.example.com/2'],
  };
  const variables = { link: 'a', deep: { list: [1] } };
  const previous = hook(config, variables);
  const unchanged = recorded(previous);

  it('the same definition has no change', () => {
    expect(recorded(previous, structuredClone(previous))).toEqual(unchanged);
  });

  it.each([
    [`${HOOK}/url`, `${ADDRESS}b`, { ...CHANGED, host: HOST }],
    [`${HOOK}/url`, 'https://other.example.com/a', { ...CHANGED, host: 'other.example.com' }],
    [
      `${HOOK}/headers/Authorization`,
      'Basic {{ .secrets.TOKEN }}',
      { ...CHANGED, secrets: ['TOKEN'] },
    ],
    [
      `${HOOK}/headers/Authorization`,
      'Bearer {{ .secrets.OTHER }}',
      { ...CHANGED, secrets: ['OTHER'] },
    ],
    [`${HOOK}/body/note`, 'c', CHANGED],
    [`${HOOK}/body/list/1`, '1', CHANGED],
    [`${HOOK}/body/list/0`, null, CHANGED],
    [`${HOOK}/links/1`, 'https://ci.example.com/3', CHANGED],
    [`${VARIABLES}/link`, 'b', CHANGED],
    [`${VARIABLES}/deep/list/0`, 2, CHANGED],
  ])('only what is another value: %s with %j', (pointer, value, expected) => {
    expect(recorded(changed(previous, pointer, value), previous)).toEqual(
      changed(unchanged, pointer, expected),
    );
  });

  it('what was not there, or was there with another shape', () => {
    const next = hook(
      {
        ...config,
        headers: { ...config.headers, 'X-New': 'a' },
        body: { list: 'a', note: { text: 'b' }, more: [null] },
        links: [...config.links, 'https://ci.example.com/3'],
      },
      { ...variables, other: 'a' },
    );

    const node = nodeOf(recorded(next, previous));
    const before = nodeOf(unchanged);
    expect(node.config).toEqual({
      ...before.config,
      headers: { ...(before.config['headers'] as Json), 'X-New': CHANGED },
      body: { list: CHANGED, note: { text: CHANGED }, more: [CHANGED] },
      links: [HIDDEN, HIDDEN, CHANGED],
    });
    expect(node.variables).toEqual({ ...before.variables, other: CHANGED });
  });

  it('with no body, no links and no variables before, all of them are new', () => {
    const { url, body, links } = config;
    const next = hook({ url, body, links }, variables);

    expect(nodeOf(recorded(next, hook({ url })))).toMatchObject({
      config: {
        url: { ...HIDDEN, host: HOST },
        body: { list: [CHANGED, CHANGED], note: CHANGED },
        links: [CHANGED, CHANGED],
      },
      variables: { link: CHANGED, deep: { list: [CHANGED] } },
    });
  });

  it('it is the webhook with the same identifier, wherever it is', () => {
    const nodes = (...hooks: readonly Json[]) =>
      graph(
        [trigger('form'), ...hooks],
        hooks.map(({ identifier }) => link('form', identifier as string)),
      );
    const [one, two] = [
      webhook('one', { url: `${ADDRESS}1` }),
      webhook('two', { url: `${ADDRESS}2` }),
    ];
    const three = webhook('three', { url: `${ADDRESS}3` });
    const record = recorded(nodes(three, two, one), nodes(one, two));

    expect(JSON.stringify(record)).not.toContain('changed');
  });

  it('one that has another identifier now is compared with the one that it takes the place of', () => {
    const secret = (value: string) => ({ url: `${ADDRESS}${value}`, body: { note: value } });
    const next = graph(
      [trigger('form'), webhook('renamed', secret('b'))],
      [link('form', 'renamed')],
    );
    const before = graph([trigger('form'), webhook('hook', secret('a'))], [link('form', 'hook')]);

    expect(configOf(next, before)).toMatchObject({
      url: { ...CHANGED, host: HOST },
      body: { note: CHANGED },
    });
    const same = graph([trigger('form'), webhook('hook', secret('b'))], [link('form', 'hook')]);
    expect(JSON.stringify(recorded(next, same))).not.toContain('changed');
  });

  it('one that has another identifier and another place has everything as changed', () => {
    const one = webhook('one', { url: `${ADDRESS}1` });
    const gone = webhook('gone', { url: `${ADDRESS}2` });
    const renamed = webhook('renamed', { url: `${ADDRESS}3` });
    const nodes = (...hooks: readonly Json[]) =>
      graph(
        [trigger('form'), ...hooks],
        hooks.map(({ identifier }) => link('form', identifier as string)),
      );

    const record = recorded(nodes(renamed, one), nodes(one, gone));

    expect(configOf(nodes(renamed, one), nodes(one, gone))).toMatchObject({
      url: { ...CHANGED, host: HOST },
    });
    expect(JSON.stringify(record).match(/"changed"/g)).toHaveLength(1);
  });

  it('a node that had another type is a new webhook', () => {
    const asEntity = changed(previous, '/nodes/1', {
      identifier: 'hook',
      config: {
        type: 'UPSERT_ENTITY',
        blueprintIdentifier: 'service',
        mapping: { identifier: 'api' },
      },
    });

    expect(recorded(previous, asEntity)).toEqual(unchanged);
  });
});
