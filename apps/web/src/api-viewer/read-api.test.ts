/**
 * Reading an OpenAPI description (task 4.5, 060 design D6; spec "The description of an API").
 *
 * D6: "It reads only what is in the value: a `$ref` to another place is shown as text, and one
 * that goes in a circle stops." and "It has a limit of depth, of parts, of references that it follows
 * (20,000), of text (300,000 characters in all) and of YAML aliases, so that a small text that grows
 * cannot freeze the page. It says that something is left out."
 */
import { describe, expect, it } from 'vitest';

import { readApi, type ApiDescription, type Operation, type Shape } from './read-api.js';

const MAX_SHAPES = 5000;
const MAX_OPERATIONS = 500;
const MAX_FOLLOWED = 20_000;
const MAX_TEXT = 300_000;

function described(source: string | object): ApiDescription {
  const result = readApi(source);
  if (!result.ok) throw new Error(`Not read: ${result.reason}`);
  return result.api;
}

function reasonOf(source: string | object): string {
  const result = readApi(source);
  return result.ok ? 'read' : result.reason;
}

function operationsOf(api: ApiDescription): Operation[] {
  return api.groups.flatMap((group) => group.operations);
}

function onlyOperation(source: string | object): Operation {
  const [operation, ...others] = operationsOf(described(source));
  if (operation === undefined || others.length > 0) throw new Error('Expected one operation');
  return operation;
}

/** A description with one operation, `get /things`, that answers `schema`. */
function answering(schema: unknown, schemas: object = {}, openapi = '3.0.3'): object {
  return {
    openapi,
    info: { title: 'Things', version: '1' },
    paths: {
      '/things': {
        get: {
          responses: { '200': { description: 'OK', content: { 'application/json': { schema } } } },
        },
      },
    },
    components: { schemas },
  };
}

function answeredShape(source: string | object): Shape {
  const shape = onlyOperation(source).responses[0]?.contents[0]?.schema;
  if (shape === undefined) throw new Error('The answer has no shape');
  return shape;
}

function property(shape: Shape | undefined, name: string): Shape {
  const found = shape?.properties?.find((candidate) => candidate.name === name);
  if (found === undefined) throw new Error(`No property ${name}`);
  return found.shape;
}

function childrenOf(shape: Shape): Shape[] {
  return [
    ...(shape.properties ?? []).map((child) => child.shape),
    ...(shape.items === undefined ? [] : [shape.items]),
    ...(shape.anyOf ?? []),
  ];
}

/** Every shape as the page would draw it. It gives up just over the limit, so it cannot hang. */
function shapesOf(api: ApiDescription): Shape[] {
  const pending = operationsOf(api).flatMap((operation) => [
    ...operation.parameters.map((parameter) => parameter.schema),
    ...(operation.request?.contents ?? []).map((content) => content.schema),
    ...operation.responses.flatMap((response) => response.contents.map(({ schema }) => schema)),
  ]);
  const shapes: Shape[] = [];
  while (pending.length > 0 && shapes.length <= MAX_SHAPES) {
    const shape = pending.pop();
    if (shape === undefined) continue;
    shapes.push(shape);
    pending.push(...childrenOf(shape));
  }
  return shapes;
}

/** Runs `read` and expects it to take under a second. */
function quickly<T>(read: () => T): T {
  const start = performance.now();
  const result = read();
  expect(performance.now() - start).toBeLessThan(1000);
  return result;
}

const PETS_30 = `
openapi: 3.0.3
info:
  title: Pet store
  version: 1.2.0
  description: All about **pets**
servers:
  - url: https://pets.example.com/v1
  - url: javascript:alert(1)
tags:
  - name: pets
paths:
  /pets/{id}:
    summary: Not an operation
    parameters:
      - name: id
        in: path
        required: true
        description: From the path
        schema: { type: string }
      - name: trace
        in: header
        schema: { type: string }
    get:
      tags: [pets, store]
      summary: Find a pet
      description: One pet
      deprecated: true
      parameters:
        - name: id
          in: path
          required: true
          description: From the operation
          schema: { type: integer }
        - name: since
          in: query
          schema: { type: string, format: date-time }
      responses:
        200:
          description: The pet
          content:
            application/json:
              schema:
                type: object
                required: [name]
                properties:
                  name: { type: string, description: What it is called }
                  born: { type: string, format: date-time, nullable: true }
                  kind: { type: string, enum: [cat, dog] }
                  toys: { type: array, items: { type: string } }
        404:
          description: No such pet
    put:
      tags: [pets]
      requestBody:
        required: true
        description: The new pet
        content:
          application/json:
            schema: { type: object, properties: { name: { type: string } } }
      responses:
        204: { description: Done }
`;

describe('The description of an API: OpenAPI 3.0', () => {
  it('reads the title, the version, the description and the servers', () => {
    const api = described(PETS_30);

    expect(api.title).toBe('Pet store');
    expect(api.version).toBe('1.2.0');
    expect(api.description).toBe('All about **pets**');
    expect(api.servers).toEqual(['https://pets.example.com/v1', 'javascript:alert(1)']);
    expect(api.isCut).toBe(false);
  });

  it('reads each operation, and only the operations of a path', () => {
    const operations = operationsOf(described(PETS_30));

    expect(operations.map(({ id }) => id)).toEqual(['get /pets/{id}', 'put /pets/{id}']);
    expect(operations[0]).toMatchObject({
      method: 'get',
      path: '/pets/{id}',
      summary: 'Find a pet',
      description: 'One pet',
      isDeprecated: true,
    });
    expect(operations[1]?.isDeprecated).toBe(false);
  });

  it('reads what an operation needs: the parameters of the path, and the operation wins', () => {
    const [get, put] = operationsOf(described(PETS_30));
    const parameters = new Map(get?.parameters.map((parameter) => [parameter.name, parameter]));

    expect(get?.parameters).toHaveLength(3);
    expect(parameters.get('id')).toMatchObject({
      in: 'path',
      isRequired: true,
      description: 'From the operation',
      schema: { label: 'integer' },
    });
    expect(parameters.get('trace')).toMatchObject({ in: 'header', isRequired: false });
    expect(parameters.get('since')).toMatchObject({
      in: 'query',
      isRequired: false,
      schema: { label: 'string (date-time)' },
    });
    expect(get?.request).toBeUndefined();
    expect(put?.request).toMatchObject({
      isRequired: true,
      description: 'The new pet',
      contents: [{ type: 'application/json', schema: { label: 'object' } }],
    });
  });

  it('keeps two parameters with the same name in different places', () => {
    const operation = onlyOperation({
      openapi: '3.0.0',
      info: { title: 'T', version: '1' },
      paths: {
        '/a': {
          parameters: [{ name: 'id', in: 'query' }],
          get: { parameters: [{ name: 'id', in: 'header' }], responses: {} },
        },
      },
    });

    expect(operation.parameters.map((parameter) => parameter.in).sort()).toEqual([
      'header',
      'query',
    ]);
  });

  it('reads what an operation answers and the shape of its data', () => {
    const get = operationsOf(described(PETS_30))[0];
    const shape = get?.responses[0]?.contents[0]?.schema;

    expect(get?.responses).toMatchObject([
      { status: '200', description: 'The pet', contents: [{ type: 'application/json' }] },
      { status: '404', description: 'No such pet', contents: [] },
    ]);
    expect(shape?.label).toBe('object');
    expect(shape?.properties?.map(({ name, isRequired }) => [name, isRequired])).toEqual([
      ['name', true],
      ['born', false],
      ['kind', false],
      ['toys', false],
    ]);
    expect(property(shape, 'name')).toMatchObject({
      label: 'string',
      description: 'What it is called',
    });
    expect(property(shape, 'name').isNullable ?? false).toBe(false);
    expect(property(shape, 'born')).toMatchObject({
      label: 'string (date-time)',
      isNullable: true,
    });
    expect(property(shape, 'kind').enum).toEqual(['cat', 'dog']);
    expect(property(shape, 'toys')).toMatchObject({ label: 'array', items: { label: 'string' } });
  });

  it('reads the same from YAML, from JSON and from an object', () => {
    const value = answering({ type: 'string' });

    expect(described(JSON.stringify(value))).toEqual(described(value));
    expect(answeredShape(value).label).toBe('string');
  });
});

describe('The description of an API: OpenAPI 3.1', () => {
  it('reads a type that can be null', () => {
    const shape = answeredShape(answering({ type: ['string', 'null'] }, {}, '3.1.0'));

    expect(shape).toMatchObject({ label: 'string', isNullable: true });
  });

  it('reads a description with no paths', () => {
    const api = described({
      openapi: '3.1.1',
      info: { title: 'Only events', version: '2' },
      webhooks: {},
    });

    expect(api).toMatchObject({ title: 'Only events', groups: [], isCut: false });
  });
});

describe('The groups', () => {
  it('follow the order of the tags, then of appearance, with the ones with no tag last', () => {
    const get = (...tags: string[]): object => ({ get: { tags, responses: {} } });
    const api = described({
      openapi: '3.0.0',
      info: { title: 'T', version: '1' },
      tags: [{ name: 'pets' }, { name: 'store' }],
      paths: {
        '/none': { get: { responses: {} } },
        '/late': get('late'),
        '/store': get('store', 'pets'),
        '/later': get('later'),
        '/pets': get('pets'),
        '/late-too': get('late'),
      },
    });

    expect(api.groups.map(({ name, operations }) => [name, operations.map((o) => o.path)])).toEqual(
      [
        ['pets', ['/pets']],
        ['store', ['/store']],
        ['late', ['/late', '/late-too']],
        ['later', ['/later']],
        [null, ['/none']],
      ],
    );
  });
});

describe('Shapes made of others', () => {
  it.each(['oneOf', 'anyOf'])('reads the choices of %s', (key) => {
    const shape = answeredShape(answering({ [key]: [{ type: 'string' }, { type: 'integer' }] }));

    expect(shape.anyOf?.map(({ label }) => label)).toEqual(['string', 'integer']);
  });

  it('puts together the properties of allOf', () => {
    const shape = answeredShape(
      answering(
        {
          allOf: [
            { $ref: '#/components/schemas/Base' },
            { type: 'object', properties: { name: { type: 'string' } } },
          ],
        },
        { Base: { type: 'object', required: ['id'], properties: { id: { type: 'integer' } } } },
      ),
    );

    expect(shape.label).toBe('object');
    expect(shape.properties).toHaveLength(2);
    expect(shape.properties?.find(({ name }) => name === 'id')).toMatchObject({
      isRequired: true,
      shape: { label: 'integer' },
    });
    expect(shape.properties?.find(({ name }) => name === 'name')).toMatchObject({
      isRequired: false,
      shape: { label: 'string' },
    });
  });
});

describe('A $ref', () => {
  it('is followed in parameters, request bodies, responses and schemas', () => {
    const operation = onlyOperation({
      openapi: '3.0.3',
      info: { title: 'T', version: '1' },
      paths: {
        '/a': {
          post: {
            parameters: [{ $ref: '#/components/parameters/Page' }],
            requestBody: { $ref: '#/components/requestBodies/Body' },
            responses: { '400': { $ref: '#/components/responses/Bad' } },
          },
        },
      },
      components: {
        parameters: { Page: { name: 'page', in: 'query', schema: { type: 'integer' } } },
        requestBodies: {
          Body: { required: true, content: { 'text/plain': { schema: { type: 'string' } } } },
        },
        responses: {
          Bad: {
            description: 'Bad request',
            content: { 'application/json': { schema: { $ref: '#/components/schemas/Problem' } } },
          },
        },
        schemas: { Problem: { type: 'object', properties: { code: { type: 'string' } } } },
      },
    });

    expect(operation.parameters).toMatchObject([
      { name: 'page', in: 'query', schema: { label: 'integer' } },
    ]);
    expect(operation.request).toMatchObject({
      isRequired: true,
      contents: [{ type: 'text/plain', schema: { label: 'string' } }],
    });
    expect(operation.responses).toMatchObject([{ status: '400', description: 'Bad request' }]);
    expect(property(operation.responses[0]?.contents[0]?.schema, 'code').label).toBe('string');
  });

  it.each([
    ['a/b', '#/components/schemas/a~1b'],
    ['a~b', '#/components/schemas/a~0b'],
    ['a~1b', '#/components/schemas/a~01b'],
    ['a b', '#/components/schemas/a%20b'],
  ])('finds the name %s with its escapes', (name, $ref) => {
    expect(answeredShape(answering({ $ref }, { [name]: { type: 'boolean' } })).label).toBe(
      'boolean',
    );
  });

  it.each([
    'https://other.example/schema.json',
    'https://other.example/api.yaml#/components/schemas/Pet',
    './other.yaml#/Pet',
    'javascript:alert(1)',
  ])('to another place is not followed: %s', ($ref) => {
    expect(answeredShape(answering({ $ref }))).toMatchObject({ stopped: 'elsewhere', ref: $ref });
  });

  it('that goes in a circle stops', () => {
    const api = answering(
      { $ref: '#/components/schemas/Node' },
      {
        Node: {
          type: 'object',
          properties: {
            name: { type: 'string' },
            children: { type: 'array', items: { $ref: '#/components/schemas/Node' } },
          },
        },
      },
    );
    const shape = answeredShape(api);

    expect(property(shape, 'name').label).toBe('string');
    expect(property(shape, 'children').items?.stopped).toBe('circle');
    expect(described(api).isCut).toBe(false);
  });

  it('that is used twice, with no circle, is shown twice', () => {
    const $ref = '#/components/schemas/Money';
    const shape = answeredShape(
      answering(
        { type: 'object', properties: { price: { $ref }, tax: { $ref } } },
        { Money: { type: 'number' } },
      ),
    );

    expect(property(shape, 'price')).toMatchObject({ label: 'number' });
    expect(property(shape, 'tax')).toMatchObject({ label: 'number' });
    expect(property(shape, 'tax').stopped).toBeUndefined();
  });

  it('to itself, or to one that comes back, never hangs', () => {
    const schemas = {
      Self: { $ref: '#/components/schemas/Self' },
      A: { $ref: '#/components/schemas/B' },
      B: { allOf: [{ $ref: '#/components/schemas/A' }] },
    };

    expect(
      quickly(() => answeredShape(answering({ $ref: '#/components/schemas/Self' }, schemas)))
        .stopped,
    ).toBe('circle');
    expect(() =>
      quickly(() => readApi(answering({ $ref: '#/components/schemas/A' }, schemas))),
    ).not.toThrow();
    expect(() =>
      quickly(() =>
        readApi({
          openapi: '3.0.0',
          info: { title: 'T', version: '1' },
          paths: {
            '/a': {
              get: {
                parameters: [{ $ref: '#/components/parameters/P' }],
                responses: { '200': { $ref: '#/components/responses/R' } },
              },
            },
          },
          components: {
            parameters: { P: { $ref: '#/components/parameters/P' } },
            responses: { R: { $ref: '#/components/responses/R' } },
          },
        }),
      ),
    ).not.toThrow();
  });
});

describe('The limits', () => {
  /** `levels` objects, one inside the other. */
  function nested(levels: number): object {
    let schema: object = { type: 'string' };
    for (let level = 1; level < levels; level += 1) {
      schema = { type: 'object', properties: { next: schema } };
    }
    return schema;
  }

  it('shows eight levels and stops', () => {
    const shallow = shapesOf(described(answering(nested(8))));
    const deep = shapesOf(described(answering(nested(30))));
    const shown = deep.filter(({ stopped }) => stopped === undefined);

    expect(shallow).toHaveLength(8);
    expect(shallow.every(({ stopped }) => stopped === undefined)).toBe(true);
    expect(deep.filter(({ stopped }) => stopped === 'depth')).toHaveLength(1);
    // The root is level 0 or level 1: the design leaves it open.
    expect([8, 9]).toContain(shown.length);
  });

  it('cuts one that grows at each level, in under a second', () => {
    const schemas: Record<string, object> = { L20: { type: 'string' } };
    for (let level = 0; level < 20; level += 1) {
      const next = { $ref: `#/components/schemas/L${String(level + 1)}` };
      schemas[`L${String(level)}`] = {
        type: 'object',
        properties: Object.fromEntries(
          Array.from({ length: 10 }, (_, index) => [`p${String(index)}`, next]),
        ),
      };
    }
    const api = quickly(() => described(answering({ $ref: '#/components/schemas/L0' }, schemas)));

    expect(api.isCut).toBe(true);
    expect(shapesOf(api).length).toBeLessThanOrEqual(MAX_SHAPES);
    expect(shapesOf(api).length).toBeGreaterThan(0);
  });

  it('counts the shapes of all the operations together', () => {
    const wide = {
      type: 'object',
      properties: Object.fromEntries(
        Array.from({ length: 100 }, (_, index) => [`p${String(index)}`, { type: 'string' }]),
      ),
    };
    const responses = { '200': { content: { 'application/json': { schema: wide } } } };
    const api = described({
      openapi: '3.0.0',
      info: { title: 'T', version: '1' },
      paths: Object.fromEntries(
        Array.from({ length: 100 }, (_, index) => [`/p${String(index)}`, { get: { responses } }]),
      ),
    });

    expect(api.isCut).toBe(true);
    expect(shapesOf(api).length).toBeLessThanOrEqual(MAX_SHAPES);
  });

  it.each([
    [MAX_OPERATIONS, false],
    [MAX_OPERATIONS + 1, true],
  ])('with %i operations, is it cut: %s', (count, isCut) => {
    const api = described({
      openapi: '3.0.0',
      info: { title: 'T', version: '1' },
      paths: Object.fromEntries(
        Array.from({ length: count }, (_, index) => [`/p${String(index)}`, { get: {} }]),
      ),
    });

    expect(operationsOf(api)).toHaveLength(MAX_OPERATIONS);
    expect(api.isCut).toBe(isCut);
  });

  it('refuses a YAML whose aliases grow, in under a second', () => {
    const lines = ['a0: &a0 [x, x, x, x, x, x, x, x, x, x]'];
    for (let level = 1; level < 12; level += 1) {
      const alias = `*a${String(level - 1)}`;
      lines.push(
        `a${String(level)}: &a${String(level)} [${Array.from({ length: 10 }, () => alias).join(', ')}]`,
      );
    }
    const text = `openapi: 3.0.0\ninfo: { title: T, version: '1' }\npaths: {}\n${lines.join('\n')}\n`;

    expect(['too_large', 'unreadable']).toContain(quickly(() => reasonOf(text)));
  });
});

describe('The limit of references that are followed', () => {
  /** `count` operations, each with the answers `responses`. */
  function answeringTimes(count: number, responses: object, more: object = {}): object {
    return {
      openapi: '3.0.0',
      info: { title: 'T', version: '1' },
      paths: Object.fromEntries(
        Array.from({ length: count }, (_, index) => [`/p${String(index)}`, { get: { responses } }]),
      ),
      components: { responses: { Empty: {} } },
      ...more,
    };
  }

  it('stops a long chain that many schemas follow many times', () => {
    // Each `$ref` of the chain goes down 120 keys, with each letter as an escape.
    const down = '%61/'.repeat(119);
    const linkRef = (index: number): string =>
      `#/${down}${String(index).padStart(2, '0').replaceAll(/\d/g, '%3$&')}`;
    expect(linkRef(0).length).toBeGreaterThan(480);
    expect(linkRef(0).length).toBeLessThanOrEqual(500);

    // Counts what is followed. Far over the limit the chain ends, so that a failure is not a hang.
    let followed = 0;
    const links = Object.fromEntries(
      Array.from({ length: 60 }, (_, index) => {
        const link = {
          get $ref(): string | undefined {
            followed += 1;
            return followed > 10 * MAX_FOLLOWED ? undefined : linkRef(index + 1);
          },
        };
        return [String(index).padStart(2, '0'), index === 59 ? { type: 'string' } : link];
      }),
    );
    let nested: object = links;
    for (let level = 0; level < 118; level += 1) nested = { a: nested };

    const properties = Object.fromEntries(
      Array.from({ length: 100 }, (_, index) => [`p${String(index)}`, { $ref: '#/big' }]),
    );
    const source = {
      ...answering({ type: 'object', properties }),
      a: nested,
      s: { $ref: linkRef(0) },
      big: { allOf: Array.from({ length: 2000 }, () => ({ $ref: '#/s' })) },
    };
    const start = performance.now();
    const api = described(source);
    const time = performance.now() - start;

    expect(api.isCut).toBe(true);
    // The chain is really followed, and each step may read its `$ref` twice.
    expect(followed).toBeGreaterThan(60);
    expect(followed).toBeLessThanOrEqual(2 * MAX_FOLLOWED);
    expect(time).toBeLessThan(2000);
  });

  it('counts the ones of all the operations together: 20,000 are fine and one more is not', () => {
    const empty = { $ref: '#/components/responses/Empty' };
    const answers = (count: number): object =>
      Object.fromEntries(Array.from({ length: count }, (_, index) => [String(200 + index), empty]));
    const most = answeringTimes(MAX_OPERATIONS, answers(MAX_FOLLOWED / MAX_OPERATIONS));
    const oneMore = answeringTimes(MAX_OPERATIONS, answers(MAX_FOLLOWED / MAX_OPERATIONS));
    Object.assign(oneMore, {
      paths: {
        ...(oneMore as { paths: object }).paths,
        '/p0': { get: { responses: answers(MAX_FOLLOWED / MAX_OPERATIONS + 1) } },
      },
    });

    expect(described(most).isCut).toBe(false);
    expect(described(oneMore).isCut).toBe(true);
  });

  it('does not cut an ordinary large description: 400 operations with 5 references each', () => {
    const schema = { $ref: '#/components/schemas/Pet' };
    const content = { 'application/json': { schema } };
    const operation = {
      summary: 'Change one of the pets of the store',
      description: 'It answers with the pet as it is after the change.',
      parameters: [
        { $ref: '#/components/parameters/Id' },
        { $ref: '#/components/parameters/Trace' },
      ],
      requestBody: { content },
      responses: {
        '200': { description: 'The pet', content },
        '404': { $ref: '#/components/responses/Missing' },
      },
    };
    const api = described({
      openapi: '3.0.0',
      info: { title: 'Pets', version: '1' },
      paths: Object.fromEntries(
        Array.from({ length: 400 }, (_, index) => [
          `/pets${String(index)}/{id}`,
          { put: operation },
        ]),
      ),
      components: {
        parameters: {
          Id: { name: 'id', in: 'path', required: true, schema: { type: 'string' } },
          Trace: { name: 'trace', in: 'header', schema: { type: 'string' } },
        },
        responses: { Missing: { description: 'No such pet' } },
        schemas: {
          Pet: {
            type: 'object',
            properties: { name: { type: 'string', description: 'What it is called' } },
          },
        },
      },
    });
    const last = operationsOf(api).at(-1);

    expect(api.isCut).toBe(false);
    expect(operationsOf(api)).toHaveLength(400);
    expect(last?.parameters.map(({ name }) => name)).toEqual(['id', 'trace']);
    expect(property(last?.request?.contents[0]?.schema, 'name').label).toBe('string');
    expect(property(last?.responses[0]?.contents[0]?.schema, 'name').label).toBe('string');
    expect(last?.responses[1]?.description).toBe('No such pet');
  });
});

describe('The limit of text', () => {
  /** Every text of `value`, at any depth. */
  function textsOf(value: unknown): string[] {
    if (typeof value === 'string') return [value];
    if (typeof value !== 'object' || value === null) return [];
    return Object.values(value).flatMap(textsOf);
  }

  /** A text whose half is easy to know: it starts with `<` and ends with `>`. */
  function longText(length: number): string {
    return `<${'x'.repeat(length - 2)}>`;
  }

  /** It is cut, all its text is within the limit, and `text` is there whole or not at all. */
  function expectWithinLimit(api: ApiDescription, text: string): void {
    const texts = textsOf(api);
    const total = texts.reduce((sum, { length }) => sum + length, 0);
    const parts = texts.filter((candidate) => candidate.includes('xx') || /[<>]/.test(candidate));

    expect(api.isCut).toBe(true);
    // A tenth more, for what the design does not call text: ids, methods and types.
    expect(total).toBeLessThanOrEqual(MAX_TEXT * 1.1);
    expect(parts.length).toBeGreaterThan(0);
    expect(parts.filter((candidate) => !candidate.includes(text))).toHaveLength(0);
  }

  function propertiesTo(count: number, ref: string): object {
    return {
      type: 'object',
      properties: Object.fromEntries(
        Array.from({ length: count }, (_, index) => [`p${String(index)}`, { $ref: ref }]),
      ),
    };
  }

  it('counts a summary each time that it is shown: 500 paths that point to one', () => {
    const summary = longText(50_000);
    const api = described({
      openapi: '3.1.0',
      info: { title: 'T', version: '1' },
      paths: Object.fromEntries(
        Array.from({ length: 500 }, (_, index) => [`/p${String(index)}`, { $ref: '#/item' }]),
      ),
      item: { get: { summary } },
    });

    expectWithinLimit(api, summary);
  });

  it('counts a description each time that it is shown: 3,000 properties that point to one', () => {
    const description = longText(400);
    const schemas = { Long: { type: 'string', description } };
    const api = described(answering(propertiesTo(3000, '#/components/schemas/Long'), schemas));

    expectWithinLimit(api, description);
  });

  const TEXT = longText(5000);

  it.each<[string, object]>([
    ['the values of an enum', { enum: [TEXT, TEXT] }],
    ['the name of a property', { type: 'object', properties: { [TEXT]: { type: 'string' } } }],
    ['a type', { type: TEXT }],
    ['a format', { type: 'string', format: TEXT }],
    ['a $ref that is not followed', { $ref: `other.yaml#${TEXT}` }],
  ])('counts %s', (_name, schema) => {
    const api = described(
      answering(propertiesTo(500, '#/components/schemas/Long'), { Long: schema }),
    );

    expectWithinLimit(api, TEXT);
  });

  it.each<[string, object]>([
    ['the description of an operation', { description: TEXT }],
    ['the name of a parameter', { parameters: [{ name: TEXT, in: 'query' }] }],
    [
      'the description of a parameter',
      { parameters: [{ name: 'a', in: 'query', description: TEXT }] },
    ],
    ['the description of a request body', { requestBody: { description: TEXT } }],
    ['the type of a content', { requestBody: { content: { [TEXT]: {} } } }],
    ['the status of an answer', { responses: { [TEXT]: {} } }],
    ['the description of an answer', { responses: { '200': { description: TEXT } } }],
  ])('counts %s', (_name, operation) => {
    const api = described({
      openapi: '3.1.0',
      info: { title: 'T', version: '1' },
      paths: Object.fromEntries(
        Array.from({ length: 500 }, (_, index) => [`/p${String(index)}`, { $ref: '#/item' }]),
      ),
      item: { get: operation },
    });

    expectWithinLimit(api, TEXT);
  });

  it('does not cut one text of 90,000 characters', () => {
    const description = longText(90_000);
    const api = described({
      openapi: '3.0.0',
      info: { title: 'T', version: '1', description },
      paths: { '/p': { get: { summary: 'One' } } },
    });

    expect(api.isCut).toBe(false);
    expect(api.description).toBe(description);
    expect(operationsOf(api)[0]?.summary).toBe('One');
  });
});

describe('One that cannot be read', () => {
  it.each(['a: [1, 2', '{"openapi": "3.0.0", ', 'a: 1\n b: 2\n- c'])(
    'is unreadable: %j',
    (text) => {
      expect(reasonOf(text)).toBe('unreadable');
    },
  );

  it.each(['', 'only some words', '- a\n- list', 'null', '42'])(
    'is not a description: %j',
    (text) => {
      expect(readApi(text).ok).toBe(false);
    },
  );

  it.each([
    { swagger: '2.0', info: { title: 'Old', version: '1' }, paths: {} },
    { info: { title: 'None', version: '1' }, paths: {} },
    { openapi: '3.2.0', info: { title: 'Next', version: '1' }, paths: {} },
    { openapi: '3.10.0', info: { title: 'Far', version: '1' }, paths: {} },
    { openapi: '4.0.0', info: { title: 'Far', version: '1' }, paths: {} },
    { openapi: { major: 3 }, info: { title: 'Odd', version: '1' }, paths: {} },
  ])('is of another version: %j', (value) => {
    expect(reasonOf(value)).toBe('version');
    expect(reasonOf(JSON.stringify(value))).toBe('version');
  });
});

describe('Wrong and hostile values', () => {
  it('leaves out what is wrong and keeps the rest', () => {
    const api = described({
      openapi: '3.0.0',
      info: { title: 'T', version: '1', description: 7 },
      servers: [null, 'x', { url: 5 }, { url: 'https://ok.example' }],
      tags: [null, 'pets', { name: 3 }],
      paths: {
        '/null': null,
        '/text': 'get',
        '/bad': { get: null, put: 'x', post: [] },
        '/good': {
          parameters: 'none',
          get: {
            summary: {},
            tags: 'pets',
            parameters: [null, 3, { in: 'query' }, { name: 'q', in: 'query', schema: 'string' }],
            requestBody: 'x',
            responses: {
              '200': null,
              '201': { description: 'Made', content: { 'a/b': null, 'c/d': { schema: 9 } } },
            },
          },
        },
      },
    });
    const good = operationsOf(api).find(({ path }) => path === '/good');

    expect(api.title).toBe('T');
    expect(api.description).toBeUndefined();
    expect(api.servers).toEqual(['https://ok.example']);
    expect(good?.summary).toBeUndefined();
    expect(good?.parameters.map(({ name }) => name)).toEqual(['q']);
    expect(good?.request).toBeUndefined();
    expect(good?.responses.find(({ status }) => status === '201')?.description).toBe('Made');
  });

  it.each([
    { info: null },
    { paths: [] },
    { paths: 'x' },
    { servers: {} },
    { tags: {} },
    { components: null },
  ])('never throws with %j', (part) => {
    expect(() =>
      readApi({ ...answering({ $ref: '#/components/schemas/None' }), ...part }),
    ).not.toThrow();
  });

  it.each([
    { type: 7 },
    { type: [] },
    { type: 'object', properties: [] },
    { type: 'object', properties: { a: null }, required: 'a' },
    { type: 'array', items: null },
    { type: 'string', enum: 'a' },
    { oneOf: {} },
    { allOf: [null, 3] },
    { $ref: 5 },
    { $ref: '#/components/schemas/None' },
    { $ref: '#/%E0%A4%A' },
    { $ref: '#' },
  ])('never throws with the shape %j', (schema) => {
    expect(() => readApi(answering(schema))).not.toThrow();
  });

  it('never changes the prototype of other objects', () => {
    const before = Object.getOwnPropertyNames(Object.prototype).sort();
    const text = `{
      "openapi": "3.0.0",
      "__proto__": { "polluted": true },
      "info": { "title": "T", "version": "1", "__proto__": { "polluted": true } },
      "paths": {
        "__proto__": { "get": { "tags": ["__proto__"], "responses": {} } },
        "constructor": { "get": { "tags": ["constructor"], "responses": {} } },
        "/a": { "get": { "responses": { "200": { "content": { "a/b": { "schema": {
          "type": "object",
          "properties": {
            "__proto__": { "polluted": true },
            "constructor": { "properties": { "prototype": { "polluted": true } } },
            "own": { "$ref": "#/__proto__/polluted" },
            "made": { "$ref": "#/components/schemas/constructor" }
          }
        } } } } } } }
      },
      "components": { "schemas": {} }
    }`;

    expect(() => readApi(text)).not.toThrow();
    expect(() => readApi(JSON.parse(text) as object)).not.toThrow();
    expect(({} as Record<string, unknown>).polluted).toBeUndefined();
    expect(Object.getOwnPropertyNames(Object.prototype).sort()).toEqual(before);
  });

  it('does not change the value that it reads', () => {
    const value = answering({ allOf: [{ type: 'object', properties: { a: { type: 'string' } } }] });
    const copy = structuredClone(value);
    readApi(value);

    expect(value).toEqual(copy);
  });
});
