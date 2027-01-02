/**
 * The oRPC contract (task 9.1, 9.3; design D2, D3, D11; spec "Published API
 * contract"). Contract-first: every procedure's input/output is a Zod
 * schema, the routes mirror design D11's table exactly (percent-encoding an
 * entity identifier containing `/` only matters once an actual HTTP
 * transport exists, from 002 onward -- there is none in 001, design D2), and
 * the high-risk leaves (`blueprints.update`, `blueprints.delete`,
 * `entities.delete`, and `teams.delete`, `teams.addMember` and
 * `teams.removeMember` of 053 design D2) carry `x-tayzu-risk: high`.
 *
 * The context (`tenantId`, `actor`) is host-supplied only and never a field
 * of any input schema here (design D3). `./contract.ts`'s `checkContract`
 * (task 9.3) enforces that independently of `catalogContract` ever
 * regressing.
 *
 * Input schemas stay structural and permissive (for example
 * `schema.properties` is `Record<string, unknown>`): the authoritative
 * meta-validation is `domain/blueprint-definition.ts`'s hand-written parser
 * (design D6), run by the service layer inside the tenant transaction. This
 * layer's job is the public shape, not re-implementing that validation.
 * Output schemas are precise: they mirror `../service/blueprints.ts` and
 * `../service/entities.ts`'s plain TS interfaces field for field, since
 * their values always come from this package's own output builders.
 *
 * design D11's route table places the resource identifier in the URL as a
 * named path parameter (`{blueprint}`, `{entity}`), which is what
 * `OpenAPIGenerator` needs the input schema's property to be literally named
 * (`@orpc/openapi`'s `checkParamsSchema`). Every plain TS service interface
 * (`GetBlueprintInput.identifier`, `GetEntityInput.identifier`, ...) and
 * every in-process caller in 001 uses `identifier` instead (there is no HTTP
 * transport to extract a URL segment from yet). `withBlueprintPathParam` and
 * `withEntityPathParam` bridge the two with a `z.preprocess` rename, so the
 * same schema accepts either key: `@orpc/zod/zod4`'s converter resolves a
 * preprocess pipe's "input" JSON Schema to its wrapped object schema (not to
 * "any"), so the renamed field still satisfies `checkParamsSchema`.
 *
 * The customization operations (047 design D4 to D6) and the ones on teams (053
 * design D2) are the exception to the
 * permissive inputs: the objects of their writes are strict, because `z.object`
 * drops an unknown key without telling the caller. Their size and count limits
 * stay in the service, which answers `CATALOG_LIMIT_EXCEEDED`.
 *
 * This module is browser-safe (003 design D4): its imports, type-only ones
 * included, are only `@orpc/contract`, `zod` and a list of names, so `@tayzu/web` can consume
 * it through the `@tayzu/catalog/contract` export. The OpenAPI document
 * generation and drift check stay in `./contract.ts`, which re-exports
 * `catalogContract`.
 */
import { oc, type ContractRouterClient, type OpenAPI } from '@orpc/contract';
import { z } from 'zod';

import { AUDIT_ACTIONS, AUDIT_KINDS } from '../domain/audit-kinds.js';

// ---------------------------------------------------------------------------
// Shared building blocks
// ---------------------------------------------------------------------------

/** `Record<string, string>` (`CreateBlueprintInput.title`): loose on input, the domain owns locale/length rules (D6). */
const localizedTextInputSchema = z.record(z.string(), z.string());

/** `domain/localized-text.ts`'s `LocalizedText`: `en` required, `es` optional. */
const localizedTextOutputSchema = z.object({ en: z.string(), es: z.string().optional() });

/** `CreateBlueprintInput.schema`/`statusSchema`: structural only (D6 owns the property-schema subset). */
const propertySchemaInputSchema = z.object({
  properties: z.record(z.string(), z.unknown()).optional(),
  required: z.array(z.string()).optional(),
});

const relationDefinitionInputSchema = z.object({
  title: localizedTextInputSchema,
  target: z.string(),
  many: z.boolean().optional(),
  required: z.boolean().optional(),
});

const relationsInputSchema = z.record(z.string(), relationDefinitionInputSchema).optional();

const stringFormatOutputSchema = z.enum([
  'date-time',
  'url',
  'email',
  'markdown',
  'yaml',
  'proto',
  'timer',
]);

/** `domain/property-schema.ts`'s `PageSpec`. */
const pageSpecOutputSchema = z.enum(['embedded-url', 'open-api', 'async-api']);

/** `domain/property-schema.ts`'s `EnumColors`: from an enum value, as a string, to a palette name. */
const enumColorsOutputSchema = z.record(
  z.string(),
  z.enum(['blue', 'teal', 'green', 'yellow', 'orange', 'red', 'pink', 'purple', 'brown', 'gray']),
);

/** `domain/property-schema.ts`'s `StringPropertyDefinition`. */
const stringPropertyOutputSchema = z.object({
  type: z.literal('string'),
  title: localizedTextOutputSchema,
  icon: z.string().optional(),
  format: stringFormatOutputSchema.optional(),
  spec: pageSpecOutputSchema.optional(),
  minLength: z.number().optional(),
  maxLength: z.number().optional(),
  pattern: z.string().optional(),
  enum: z.array(z.string()).optional(),
  enumColors: enumColorsOutputSchema.optional(),
  default: z.string().optional(),
});

/** `domain/property-schema.ts`'s `NumberPropertyDefinition`. */
const numberPropertyOutputSchema = z.object({
  type: z.enum(['number', 'integer']),
  title: localizedTextOutputSchema,
  icon: z.string().optional(),
  minimum: z.number().optional(),
  maximum: z.number().optional(),
  enum: z.array(z.number()).optional(),
  enumColors: enumColorsOutputSchema.optional(),
  default: z.number().optional(),
});

/** `domain/property-schema.ts`'s `BooleanPropertyDefinition`. */
const booleanPropertyOutputSchema = z.object({
  type: z.literal('boolean'),
  title: localizedTextOutputSchema,
  icon: z.string().optional(),
  default: z.boolean().optional(),
});

/** `domain/property-schema.ts`'s `ArrayItemDefinition`: the property schemas above, minus `title` and `icon`. */
const arrayItemOutputSchema = z.union([
  stringPropertyOutputSchema.omit({ title: true, icon: true, spec: true }),
  numberPropertyOutputSchema.omit({ title: true, icon: true }),
  booleanPropertyOutputSchema.omit({ title: true, icon: true }),
]);

/** `domain/property-schema.ts`'s `ArrayPropertyDefinition`. */
const arrayPropertyOutputSchema = z.object({
  type: z.literal('array'),
  title: localizedTextOutputSchema,
  icon: z.string().optional(),
  items: arrayItemOutputSchema,
  minItems: z.number().optional(),
  maxItems: z.number().optional(),
  uniqueItems: z.boolean().optional(),
});

/** `domain/property-schema.ts`'s `ObjectPropertyDefinition`. */
const objectPropertyOutputSchema = z.object({
  type: z.literal('object'),
  title: localizedTextOutputSchema,
  icon: z.string().optional(),
  format: z.literal('labeled-url').optional(),
  spec: pageSpecOutputSchema.optional(),
});

/** `domain/property-schema.ts`'s `PropertyDefinition` union. */
const propertyDefinitionOutputSchema = z.union([
  stringPropertyOutputSchema,
  numberPropertyOutputSchema,
  booleanPropertyOutputSchema,
  arrayPropertyOutputSchema,
  objectPropertyOutputSchema,
]);

/** `domain/blueprint-definition.ts`'s `ParsedPropertySchema`. */
const propertySchemaOutputSchema = z.object({
  properties: z.record(z.string(), propertyDefinitionOutputSchema),
  required: z.array(z.string()),
});

/** `domain/relation-definition.ts`'s `RelationDefinition`. */
const relationDefinitionOutputSchema = z.object({
  title: localizedTextOutputSchema,
  target: z.string(),
  many: z.boolean(),
  required: z.boolean(),
});

const actorTypeOutputSchema = z.enum(['user', 'agent', 'integration', 'system', 'workflow']);

/** `domain/context.ts`'s `Principal`, used bare for `onBehalfOf`. */
const principalOutputSchema = z.object({ type: actorTypeOutputSchema, id: z.string() });

/** `domain/context.ts`'s `CatalogContext['actor']`: a `Principal` plus an optional delegating `Principal`. */
const actorOutputSchema = principalOutputSchema.extend({
  onBehalfOf: principalOutputSchema.optional(),
});

/** `../service/blueprints.ts`'s `BlueprintOutput`. */
/** The three lists of 011 design D2. The domain validates each property. */
const computedDefinitionsSchema = {
  mirrorProperties: z.record(z.string(), z.unknown()).optional(),
  calculationProperties: z.record(z.string(), z.unknown()).optional(),
  aggregationProperties: z.record(z.string(), z.unknown()).optional(),
};

/** What a reader shows of each one. The rest is what somebody wrote. */
const computedListOutputSchema = z.record(
  z.string(),
  z.looseObject({ title: localizedTextOutputSchema, icon: z.string().optional() }),
);
const computedDefinitionsOutputSchema = {
  mirrorProperties: computedListOutputSchema.optional(),
  calculationProperties: computedListOutputSchema.optional(),
  aggregationProperties: computedListOutputSchema.optional(),
};

const plainTypeOutputSchema = z.union([
  z.object({
    type: z.literal('string'),
    format: stringFormatOutputSchema.optional(),
    enumColors: enumColorsOutputSchema.optional(),
  }),
  z.object({
    type: z.enum(['number', 'integer', 'boolean']),
    enumColors: enumColorsOutputSchema.optional(),
  }),
]);

/** `../service/computed-blueprints.ts`'s `ComputedPropertyOutput`. */
const computedPropertyOutputSchema = z.object({
  kind: z.enum(['mirror', 'calculation', 'aggregation']),
  property: z.union([
    plainTypeOutputSchema,
    z.object({ type: z.literal('array'), items: plainTypeOutputSchema }),
    z.object({ type: z.literal('object') }),
  ]),
  restricted: z.boolean(),
  /** Of a calculation, and only in `blueprints.get`. */
  failed: z.number().int().positive().optional(),
});

const blueprintOutputSchema = z.object({
  identifier: z.string(),
  title: localizedTextOutputSchema,
  description: localizedTextOutputSchema.optional(),
  icon: z.string().optional(),
  schema: propertySchemaOutputSchema,
  statusSchema: propertySchemaOutputSchema.optional(),
  relations: z.record(z.string(), relationDefinitionOutputSchema),
  ...computedDefinitionsOutputSchema,
  computed: z.record(z.string(), computedPropertyOutputSchema).optional(),
  version: z.number().int(),
  createdAt: z.string(),
  createdBy: actorOutputSchema,
  updatedAt: z.string(),
  updatedBy: actorOutputSchema,
});

const blueprintListOutputSchema = z.object({
  items: z.array(blueprintOutputSchema).readonly(),
  cursor: z.string().optional(),
});

const relationValueOutputSchema = z.union([z.string(), z.array(z.string())]);

/** `../service/entities.ts`'s `EntitySpecWriteInput`: loose, the domain validates cardinality and shape. */
const entitySpecWriteInputSchema = z
  .object({
    properties: z.record(z.string(), z.unknown()).optional(),
    relations: z.record(z.string(), z.unknown()).optional(),
  })
  .optional();

/** `../service/entities.ts`'s `EntityStatusOutput`. */
const entityStatusOutputSchema = z.object({
  properties: z.record(z.string(), z.unknown()),
  relations: z.record(z.string(), relationValueOutputSchema),
  observedGeneration: z.number().int(),
  observedAt: z.string(),
  source: z.string(),
});

/** `../service/entities.ts`'s `EntityOutput`. */
const entityOutputSchema = z.object({
  blueprint: z.string(),
  identifier: z.string(),
  title: z.string(),
  icon: z.string().optional(),
  spec: z.object({
    properties: z.record(z.string(), z.unknown()),
    relations: z.record(z.string(), relationValueOutputSchema),
  }),
  status: entityStatusOutputSchema.nullable(),
  generation: z.number().int(),
  version: z.number().int(),
  createdAt: z.string(),
  createdBy: actorOutputSchema,
  updatedAt: z.string(),
  updatedBy: actorOutputSchema,
  /** Only of one entity: its timers whose date was already too old when it was written (060 D2). */
  ignoredTimers: z.array(z.string()).readonly().optional(),
});

const entityListOutputSchema = z.object({
  items: z.array(entityOutputSchema).readonly(),
  cursor: z.string().optional(),
});

/** `../service/entities.ts`'s `UpsertEntityOutput`. */
const upsertEntityOutputSchema = entityOutputSchema.extend({
  outcome: z.enum(['created', 'updated', 'unchanged']),
});

const relatedEntitySummaryOutputSchema = z.object({
  blueprint: z.string(),
  identifier: z.string(),
  title: z.string(),
});

/** `../service/entities.ts`'s `RelatedEntityItem`. */
const relatedEntityItemOutputSchema = z.object({
  relation: z.string(),
  scope: z.enum(['spec', 'status']),
  sourceBlueprint: z.string(),
  entity: relatedEntitySummaryOutputSchema,
});

const listRelatedOutputSchema = z.object({
  items: z.array(relatedEntityItemOutputSchema).readonly(),
  cursor: z.string().optional(),
});

/** 003 design D5: a ranked top-N list, so no cursor and no count. */
const searchEntitiesOutputSchema = z.object({
  items: z
    .array(
      z.object({
        blueprint: z.string(),
        identifier: z.string(),
        title: z.string(),
        match: z.enum(['identifier', 'title']),
      }),
    )
    .readonly(),
});

/** `domain/blueprint-permissions.ts`'s document, as it was saved (014 design D1). */
const permissionListSchema = z.strictObject({
  roles: z.array(z.literal('member')).optional(),
  teams: z.array(z.string()).optional(),
  /** Emails. */
  users: z.array(z.string()).optional(),
  ownedByTeam: z.boolean().optional(),
});
const permissionsDocumentSchema = z.strictObject({
  entities: z.strictObject({
    register: permissionListSchema.optional(),
    update: permissionListSchema.optional(),
    unregister: permissionListSchema.optional(),
    updateProperties: z.record(z.string(), permissionListSchema).optional(),
    updateRelations: z.record(z.string(), permissionListSchema).optional(),
  }),
});

/** `../service/blueprint-permissions.ts`'s `PermissionsOutput`. */
const permissionsOutputSchema = z.object({
  permissions: permissionsDocumentSchema.nullable(),
  version: z.number().int().nullable(),
  /** What the lists name and does not exist any more. */
  unknown: z.object({
    teams: z.array(z.string()).readonly(),
    users: z.array(z.string()).readonly(),
    properties: z.array(z.string()).readonly(),
    relations: z.array(z.string()).readonly(),
  }),
  /** Something is saved and nobody can read it: only administrators and moderators write. */
  isUnreadable: z.literal(true).optional(),
});

/** `../service/blueprint-permissions-explain.ts`'s `ExplainPermissionsOutput`. */
const permissionAnswerSchema = z.object({
  allowed: z.boolean(),
  /** With `general`, a "no" is the general rule that does not let them. */
  reason: z.enum([
    'admin',
    'moderator',
    'member_role',
    'team',
    'person',
    'owning_team',
    'general',
    'creator',
    'locked',
    'not_listed',
    'disabled',
  ]),
});
const namedPermissionAnswersSchema = z
  .array(permissionAnswerSchema.extend({ name: z.string() }))
  .readonly();
const explainPermissionsOutputSchema = z.object({
  isActive: z.boolean(),
  actions: z.object({
    register: permissionAnswerSchema,
    update: permissionAnswerSchema,
    unregister: permissionAnswerSchema,
  }),
  properties: namedPermissionAnswersSchema,
  relations: namedPermissionAnswersSchema,
});

const sortOrderSchema = z.enum(['asc', 'desc']);

/** `domain/layout.ts`'s `ResolvedLayout`. */
const layoutItemsOutputSchema = z.array(z.object({ id: z.string(), hidden: z.boolean() }));
const layoutSortOutputSchema = z.object({ field: z.string(), order: sortOrderSchema });
const resolvedLayoutOutputSchema = z.object({
  table: z.object({ columns: layoutItemsOutputSchema, sort: layoutSortOutputSchema.optional() }),
  details: z.object({ properties: layoutItemsOutputSchema, hideEmpty: z.boolean() }),
});

/** `../service/layouts.ts`'s `LayoutOutput`. */
const layoutOutputSchema = z.object({
  layout: resolvedLayoutOutputSchema.nullable(),
  version: z.number().int().nullable(),
  canUpdate: z.boolean(),
});

const savedViewVisibilitySchema = z.enum(['personal', 'shared']);

/** `../service/saved-views.ts`'s `SavedViewOutput`. It never says who owns the view. */
const savedViewOutputSchema = z.object({
  id: z.string(),
  blueprint: z.string(),
  visibility: savedViewVisibilitySchema,
  name: z.string(),
  config: z.object({
    formatVersion: z.literal(1),
    columns: layoutItemsOutputSchema.optional(),
    sort: layoutSortOutputSchema.optional(),
    pageSize: z.number().int().optional(),
    // As stored. A strict shape would turn a malformed one into a failed read.
    filter: z.unknown().optional(),
  }),
  version: z.number().int(),
  createdAt: z.string(),
  updatedAt: z.string(),
  canUpdate: z.boolean(),
});

const savedViewListOutputSchema = z.object({ items: z.array(savedViewOutputSchema).readonly() });

const bannerLevelSchema = z.enum(['info', 'warning', 'critical']);

/** `../service/appearance.ts`'s `AppearanceOutput`. */
const appearanceOutputSchema = z.object({
  displayName: z.string().optional(),
  icon: z.string().optional(),
  banner: z
    .object({
      text: localizedTextOutputSchema,
      level: bannerLevelSchema,
      endsAt: z.string().optional(),
    })
    .optional(),
  version: z.number().int().nullable(),
  canUpdate: z.boolean(),
});

/** `../service/teams.ts`'s `TeamMembershipOutput`. */
const teamMembershipOutputSchema = z.object({ changed: z.boolean() });

// ---------------------------------------------------------------------------
// Path-parameter bridging (see the module doc comment above)
// ---------------------------------------------------------------------------

function isPlainObject(value: unknown): value is Record<string, unknown> {
  return typeof value === 'object' && value !== null && !Array.isArray(value);
}

/**
 * Renames a raw input's `identifier` field to `pathParam` before Zod
 * validates it, unless `pathParam` is already present (a future HTTP caller
 * supplying it straight from the URL) or `identifier` is absent.
 */
function renameIdentifierTo(pathParam: string): (raw: unknown) => unknown {
  return (raw) => {
    if (!isPlainObject(raw) || pathParam in raw || !('identifier' in raw)) return raw;
    const { identifier, ...rest } = raw;
    return { ...rest, [pathParam]: identifier };
  };
}

/** A blueprint-level leaf (`GetBlueprintInput`, `DeleteBlueprintInput`, `UpdateBlueprintInput`): path `{blueprint}`. */
function withBlueprintPathParam<Shape extends z.ZodRawShape>(shape: Shape) {
  return z.preprocess(
    renameIdentifierTo('blueprint'),
    z.object({ blueprint: z.string(), ...shape }),
  );
}

/** An entity-level leaf (`GetEntityInput`, ...): path `{blueprint}/entities/{entity}`. `blueprint` needs no rename. */
function withEntityPathParam<Shape extends z.ZodRawShape>(shape: Shape) {
  return z.preprocess(
    renameIdentifierTo('entity'),
    z.object({ blueprint: z.string(), entity: z.string(), ...shape }),
  );
}

// ---------------------------------------------------------------------------
// Input schemas (`../service/blueprints.ts`, `../service/entities.ts`)
// ---------------------------------------------------------------------------

const createBlueprintInputSchema = z.object({
  identifier: z.string(),
  title: localizedTextInputSchema,
  description: localizedTextInputSchema.optional(),
  icon: z.string().optional(),
  schema: propertySchemaInputSchema,
  statusSchema: propertySchemaInputSchema.optional(),
  relations: relationsInputSchema,
  ...computedDefinitionsSchema,
});

/**
 * Integer query fields arrive over HTTP as strings (design D13 query-string
 * parity). Only a canonical decimal integer string is converted; anything
 * else is left for `z.number().int()` to reject. The preprocess keeps the
 * JSON Schema type `integer` in the generated document.
 */
export const queryIntegerSchema = z.preprocess(
  (raw) => (typeof raw === 'string' && /^-?\d{1,15}$/.test(raw) ? Number(raw) : raw),
  z.number().int(),
);

const listBlueprintsInputSchema = z.object({
  pageSize: queryIntegerSchema.optional(),
  cursor: z.string().optional(),
});

const getBlueprintInputSchema = withBlueprintPathParam({});

const updateBlueprintInputSchema = withBlueprintPathParam({
  title: localizedTextInputSchema,
  description: localizedTextInputSchema.optional(),
  icon: z.string().optional(),
  schema: propertySchemaInputSchema,
  statusSchema: propertySchemaInputSchema.optional(),
  relations: relationsInputSchema,
  ...computedDefinitionsSchema,
  expectedVersion: z.number().int().optional(),
});

const deleteBlueprintInputSchema = withBlueprintPathParam({});

const createEntityInputSchema = z.object({
  blueprint: z.string(),
  identifier: z.string(),
  title: z.string(),
  icon: z.string().optional(),
  spec: entitySpecWriteInputSchema,
});

/** 003 design D6: `sort` defaults to `identifier`, `order` to `asc` (the service applies the defaults). */
const listEntitiesInputSchema = z.object({
  blueprint: z.string(),
  pageSize: queryIntegerSchema.optional(),
  cursor: z.string().optional(),
  sort: z.enum(['identifier', 'title', 'updatedAt']).optional(),
  order: z.enum(['asc', 'desc']).optional(),
});

/**
 * 005 design D5. `query` stays unknown here: the operation checks its depth and
 * size before its shape, and answers with the path of the rule that is wrong.
 */
const queryEntitiesInputSchema = z.strictObject({
  blueprint: z.string(),
  query: z.unknown().optional(),
  sort: z.enum(['identifier', 'title', 'updatedAt']).optional(),
  order: z.enum(['asc', 'desc']).optional(),
  pageSize: z.number().int().optional(),
  cursor: z.string().optional(),
  timeZone: z.string().optional(),
});

/** Valid for every blueprint. The security scan of the API also starts from it. */
const QUERY_EXAMPLE = {
  query: {
    combinator: 'and',
    rules: [
      { property: '$title', operator: 'contains', value: 'payments' },
      { property: '$updatedAt', operator: 'between', value: { preset: 'lastMonth' } },
    ],
  },
  sort: 'title',
  order: 'asc',
  pageSize: 25,
  timeZone: 'UTC',
};

/** The content of a generated JSON body, with an example. */
function withJsonExample(body: object | undefined, example: unknown) {
  const content = body !== undefined && 'content' in body ? body.content : undefined;
  const json =
    typeof content === 'object' && content !== null && 'application/json' in content
      ? content['application/json']
      : undefined;
  return { 'application/json': { ...(typeof json === 'object' ? json : {}), example } };
}

/** `../service/entity-computed.ts`'s `ComputedValuesInput`: the values that Tayzu works out. */
const computedValuesInputSchema = withBlueprintPathParam({
  identifiers: z.array(z.string()),
  properties: z.array(z.string()),
});

const computedValuesOutputSchema = z.object({
  items: z
    .array(
      z.object({
        identifier: z.string(),
        values: z.record(
          z.string(),
          z.object({
            value: z.unknown().optional(),
            problem: z.enum(['too_large', 'not_allowed', 'not_ready', 'failed']).optional(),
            stale: z.literal(true).optional(),
          }),
        ),
      }),
    )
    .readonly(),
});

const getEntityInputSchema = withEntityPathParam({});

const upsertEntityInputSchema = withEntityPathParam({
  title: z.string(),
  icon: z.string().optional(),
  spec: entitySpecWriteInputSchema,
  mode: z.enum(['replace', 'merge']),
  expectedVersion: z.number().int().optional(),
});

/**
 * Query-string booleans arrive as the strings `"true"`/`"false"`; anything
 * else is left for `z.boolean()` to reject. The preprocess keeps the JSON
 * Schema type `boolean` in the generated document.
 */
const queryBooleanSchema = z.preprocess(
  (raw) => (raw === 'true' ? true : raw === 'false' ? false : raw),
  z.boolean(),
);

/**
 * `entities.delete` uses `inputStructure: 'detailed'` (design D13): the
 * runtime reads `params` and `query` separately, so `detachReferences` comes
 * from the query string. The preprocess also accepts the flat shape every
 * in-process caller uses (`blueprint`, `identifier`/`entity`,
 * `detachReferences`) and rewrites it to `{ params, query }`.
 */
const deleteEntityInputSchema = z.preprocess(
  (raw) => {
    if (!isPlainObject(raw) || 'params' in raw || 'query' in raw) return raw;
    const { blueprint, identifier, entity, detachReferences } = raw;
    return {
      params: { blueprint, entity: entity ?? identifier },
      query: detachReferences === undefined ? {} : { detachReferences },
    };
  },
  z.object({
    params: z.object({ blueprint: z.string(), entity: z.string() }),
    query: z.object({ detachReferences: queryBooleanSchema.optional() }).default({}),
  }),
);

const writeEntityStatusInputSchema = withEntityPathParam({
  properties: z.record(z.string(), z.unknown()).optional(),
  relations: z.record(z.string(), z.unknown()).optional(),
  observedGeneration: z.number().int(),
  source: z.string(),
});

const listRelatedInputSchema = withEntityPathParam({
  direction: z.enum(['forward', 'backward']),
  scope: z.enum(['spec', 'status', 'both']).optional(),
  pageSize: queryIntegerSchema.optional(),
  cursor: z.string().optional(),
});

/**
 * 003 design D5: `q` is required and `limit` optional. Their bounds (2 to 100
 * characters after trimming and NFC normalization, a limit of at most 50) are
 * checked by the service, as `pageSize` is, so the error codes and issue
 * paths stay the catalog's own.
 */
const searchEntitiesInputSchema = z.object({
  q: z.string(),
  limit: queryIntegerSchema.optional(),
});

// ---------------------------------------------------------------------------
// Customization input schemas (047 design D4 to D6; see the module doc comment)
// ---------------------------------------------------------------------------

/** Every customization operation on one blueprint: path `{blueprint}`. */
const customizedBlueprintInputSchema = z.object({ blueprint: z.string() });

/** As `createScorecardInputSchema`: the parser of the service says where an error is. */
const setPermissionsInputSchema = customizedBlueprintInputSchema.extend({
  permissions: z.unknown(),
  expectedVersion: z.number().int().optional(),
});

/** `person` is an email, so it goes in the body: an address ends in the access log. */
const explainPermissionsInputSchema = customizedBlueprintInputSchema.extend({
  person: z.string(),
  entity: z.string().optional(),
  /** Not saved yet. `null` for none, and absent for the saved ones. */
  permissions: z.unknown().optional(),
});

const layoutItemsInputSchema = z.array(z.strictObject({ id: z.string(), hidden: z.boolean() }));

/** The service checks that entities can be sorted by `field`. */
const layoutSortInputSchema = z.strictObject({ field: z.string(), order: sortOrderSchema });

const setLayoutInputSchema = z.strictObject({
  blueprint: z.string(),
  layout: z.strictObject({
    table: z
      .strictObject({
        columns: layoutItemsInputSchema.optional(),
        sort: layoutSortInputSchema.optional(),
      })
      .optional(),
    details: z
      .strictObject({
        properties: layoutItemsInputSchema.optional(),
        hideEmpty: z.boolean().optional(),
      })
      .optional(),
  }),
  expectedVersion: z.number().int().optional(),
});

/** An operation on one stored view: path `{view}`. */
const savedViewInputSchema = z.object({ view: z.string() });

/** `filter` stays unknown, as `query` of `queryEntitiesInputSchema`. */
const savedViewConfigInputSchema = z.strictObject({
  formatVersion: z.literal(1),
  columns: layoutItemsInputSchema.optional(),
  sort: layoutSortInputSchema.optional(),
  pageSize: z.number().int().optional(),
  filter: z.unknown().optional(),
});

const createSavedViewInputSchema = z.strictObject({
  blueprint: z.string(),
  visibility: savedViewVisibilitySchema,
  name: z.string(),
  config: savedViewConfigInputSchema,
});

const updateSavedViewInputSchema = z.strictObject({
  view: z.string(),
  name: z.string(),
  config: savedViewConfigInputSchema,
  expectedVersion: z.number().int(),
});

const setAppearanceInputSchema = z.strictObject({
  displayName: z.string().optional(),
  icon: z.string().optional(),
  banner: z
    .strictObject({
      text: z.strictObject({ en: z.string(), es: z.string().optional() }),
      level: bannerLevelSchema,
      endsAt: z.string().optional(),
    })
    .optional(),
  expectedVersion: z.number().int().optional(),
});

/** `../domain/scorecard.ts`'s `LEVEL_COLORS`, which this module cannot import. */
const levelColors = [
  ...(['blue', 'turquoise', 'orange', 'purple', 'pink', 'yellow', 'green', 'red', 'gold'] as const),
  ...(['silver', 'paleBlue', 'darkGray', 'lightGray', 'bronze', 'lime', 'olive', 'brown'] as const),
] as const;

const scorecardLevelSchema = z.object({ title: z.string(), color: z.enum(levelColors) });

const scorecardQuerySchema = z.object({
  combinator: z.enum(['and', 'or']),
  conditions: z.array(
    z.object({
      property: z.string().optional(),
      relation: z.string().optional(),
      operator: z.string(),
      value: z.unknown().optional(),
    }),
  ),
});

const scorecardRuleSchema = z.object({
  identifier: z.string(),
  title: z.string(),
  description: z.string().optional(),
  level: z.string(),
  query: scorecardQuerySchema,
  deadline: z
    .object({ days: z.number().int(), remindDays: z.array(z.number().int()).readonly().optional() })
    .optional(),
});

/** `../service/scorecards.ts`'s `ScorecardOutput`. */
const scorecardOutputSchema = z.object({
  blueprint: z.string(),
  identifier: z.string(),
  title: z.string(),
  filter: scorecardQuerySchema.optional(),
  levels: z.array(scorecardLevelSchema).readonly(),
  rules: z.array(scorecardRuleSchema).readonly(),
  group: z.string().optional(),
  version: z.number().int(),
  createdAt: z.string(),
  createdBy: principalOutputSchema,
  updatedAt: z.string(),
  updatedBy: principalOutputSchema,
  canUpdate: z.boolean(),
});

const scorecardListOutputSchema = z.object({
  items: z
    .array(
      z.object({
        blueprint: z.string(),
        identifier: z.string(),
        title: z.string(),
        levels: z.array(scorecardLevelSchema).readonly(),
        group: z.string().optional(),
        ruleCount: z.number().int(),
        version: z.number().int(),
        updatedAt: z.string(),
      }),
    )
    .readonly(),
  cursor: z.string().optional(),
  canCreate: z.boolean(),
});

/** `../service/scorecard-groups.ts`'s `ScorecardGroupOutput`. */
const scorecardGroupOutputSchema = z.object({
  identifier: z.string(),
  title: z.string(),
  levels: z.array(scorecardLevelSchema).readonly(),
  blueprints: z.array(z.string()).readonly().optional(),
  rules: z.array(scorecardRuleSchema).readonly().optional(),
  filters: z.record(z.string(), scorecardQuerySchema).optional(),
  scorecards: z
    .record(
      z.string(),
      z.object({
        filter: scorecardQuerySchema.optional(),
        rules: z.array(scorecardRuleSchema).readonly(),
      }),
    )
    .optional(),
  members: z.array(z.object({ blueprint: z.string(), scorecard: z.string() })).readonly(),
  version: z.number().int(),
  createdAt: z.string(),
  createdBy: principalOutputSchema,
  updatedAt: z.string(),
  updatedBy: principalOutputSchema,
  canUpdate: z.boolean(),
});

const scorecardGroupListOutputSchema = z.object({
  items: z
    .array(
      z.object({
        identifier: z.string(),
        title: z.string(),
        levels: z.array(scorecardLevelSchema).readonly(),
        blueprints: z.array(z.string()).readonly(),
        version: z.number().int(),
        updatedAt: z.string(),
      }),
    )
    .readonly(),
  canCreate: z.boolean(),
});

const scorecardSummaryOutputSchema = z.object({
  blueprint: z.string(),
  identifier: z.string(),
  title: z.string(),
  filterCanBeChecked: z.boolean(),
  total: z.number().int(),
  levels: z.array(scorecardLevelSchema.extend({ count: z.number().int() })).readonly(),
  rules: z
    .array(
      scorecardRuleSchema.pick({ identifier: true, title: true, level: true }).extend({
        canBeChecked: z.boolean(),
        passed: z.number().int(),
      }),
    )
    .readonly(),
});

const entityScorecardsOutputSchema = z.object({
  items: z
    .array(
      z.object({
        scorecard: z.string(),
        title: z.string(),
        filterCanBeChecked: z.boolean(),
        level: z.string().nullable(),
        levels: z.array(scorecardLevelSchema).readonly(),
        rules: z
          .array(
            scorecardRuleSchema
              .omit({ query: true, deadline: true })
              .extend({ result: z.enum(['passed', 'notPassed', 'cannotBeChecked']) }),
          )
          .readonly(),
      }),
    )
    .readonly(),
});

const entityLevelsOutputSchema = z.object({
  items: z
    .array(
      z.object({
        entity: z.string(),
        levels: z
          .array(z.object({ scorecard: z.string(), level: z.string().nullable() }))
          .readonly(),
      }),
    )
    .readonly(),
});

/** `../service/rule-exceptions.ts`'s `NamedActor`. */
const namedActorSchema = z.object({
  type: actorTypeOutputSchema,
  id: z.string(),
  name: z.string().nullable(),
});

const exceptionStateSchema = z.enum([
  'waiting',
  'approved',
  'rejected',
  'withdrawn',
  'revoked',
  'ended',
]);

/** `../service/rule-exceptions.ts`'s `RuleExceptionOutput`. */
const ruleExceptionSchema = z.object({
  id: z.string(),
  rule: z.string(),
  reason: z.string(),
  until: z.string(),
  state: exceptionStateSchema,
  askedAt: z.string(),
  askedBy: namedActorSchema,
  askedFor: namedActorSchema.optional(),
  isPersonKnown: z.boolean(),
  decidedAt: z.string().optional(),
  decidedBy: namedActorSchema.optional(),
  canDecide: z.boolean(),
  canWithdraw: z.boolean(),
});

const entityNameSchema = z.object({ identifier: z.string(), title: z.string() });

const ruleExceptionListOutputSchema = z.object({
  items: z.array(ruleExceptionSchema.extend({ entity: entityNameSchema })).readonly(),
  cursor: z.string().optional(),
});

const waitingExceptionsOutputSchema = z.object({
  items: z
    .array(z.object({ blueprint: z.string(), scorecard: z.string(), count: z.number().int() }))
    .readonly(),
});

/** A record of the audit log (015 design D3): known fields, and never the cause of a run. */
const auditItemSchema = z.object({
  id: z.string(),
  occurredAt: z.string(),
  actor: namedActorSchema,
  onBehalfOf: namedActorSchema.optional(),
  action: z.enum(AUDIT_ACTIONS),
  kind: z.enum(AUDIT_KINDS),
  resource: z.object({
    id: z.string(),
    /** Of a blueprint, its title by language. */
    name: z.union([z.string(), z.record(z.string(), z.string())]).nullable(),
  }),
  blueprint: z.string().nullable(),
  changedFields: z.array(z.string()).readonly(),
  before: z.record(z.string(), z.unknown()).nullable(),
  after: z.record(z.string(), z.unknown()).nullable(),
});

const entityHistoryOutputSchema = z.object({
  items: z.array(auditItemSchema).readonly(),
  cursor: z.string().optional(),
});

const exceptionOutputSchema = z.object({ id: z.string(), state: exceptionStateSchema });

/** `../service/rule-deadline-reads.ts`'s `EntityDeadlinesOutput`. */
const entityDeadlinesOutputSchema = z.object({
  items: z
    .array(
      z.object({
        scorecard: z.string(),
        rule: z.string(),
        since: z.string().optional(),
        dueAt: z.string().optional(),
        exception: ruleExceptionSchema.optional(),
      }),
    )
    .readonly(),
  canAsk: z.boolean(),
});

/** `../service/rule-deadline-reads.ts`'s `ListDeadlinesOutput`. */
const ruleDeadlineListOutputSchema = z.object({
  items: z
    .array(
      z.object({
        entity: entityNameSchema,
        rule: z.string(),
        since: z.string(),
        dueAt: z.string(),
        exception: z
          .object({ state: z.enum(['waiting', 'approved']), until: z.string() })
          .optional(),
      }),
    )
    .readonly(),
  cursor: z.string().optional(),
  canListExceptions: z.boolean(),
});

const exceptionInputSchema = z.strictObject({ exception: z.string() });

const scorecardInputSchema = z.strictObject({ blueprint: z.string(), scorecard: z.string() });

/**
 * The definition, beside the blueprint, as in Port. Its keys stay unknown and any other is let
 * through, because the parser of the service says where an error is.
 */
const createScorecardInputSchema = z.looseObject({
  blueprint: z.string(),
  identifier: z.unknown().optional(),
  title: z.unknown().optional(),
  filter: z.unknown().optional(),
  levels: z.unknown().optional(),
  rules: z.unknown().optional(),
});

/** As `createScorecardInputSchema`: the parser of the service says where an error is. */
const createScorecardGroupInputSchema = z.looseObject({
  identifier: z.unknown().optional(),
  title: z.unknown().optional(),
  levels: z.unknown().optional(),
  blueprints: z.unknown().optional(),
  rules: z.unknown().optional(),
  filters: z.unknown().optional(),
  scorecards: z.unknown().optional(),
});

const createTeamInputSchema = z.strictObject({
  identifier: z.string(),
  title: z.string(),
  description: z.string().optional(),
});

/** An operation on one team: path `{team}`. */
const teamInputSchema = z.strictObject({ team: z.string() });

const updateTeamInputSchema = teamInputSchema.extend({
  title: z.string(),
  description: z.string().optional(),
  expectedVersion: z.number().int(),
});

/** `user` is an email, so it goes in the body: an address ends in the access log. */
const teamMemberInputSchema = teamInputSchema.extend({ user: z.string() });

// ---------------------------------------------------------------------------
// The contract (design D11)
// ---------------------------------------------------------------------------

/** design D11: "High-risk procedures ... carry `x-tayzu-risk: high` in the OpenAPI document." */
export function markHighRisk(current: OpenAPI.OperationObject): OpenAPI.OperationObject {
  const marked = { ...current, 'x-tayzu-risk': 'high' };
  return marked;
}

export const catalogContract = oc.router({
  blueprints: {
    create: oc
      .route({ method: 'POST', path: '/v1/blueprints' })
      .input(createBlueprintInputSchema)
      .output(blueprintOutputSchema),
    list: oc
      .route({ method: 'GET', path: '/v1/blueprints' })
      .input(listBlueprintsInputSchema)
      .output(blueprintListOutputSchema),
    get: oc
      .route({ method: 'GET', path: '/v1/blueprints/{blueprint}' })
      .input(getBlueprintInputSchema)
      .output(blueprintOutputSchema),
    update: oc
      .route({ method: 'PUT', path: '/v1/blueprints/{blueprint}', spec: markHighRisk })
      .input(updateBlueprintInputSchema)
      .output(blueprintOutputSchema),
    delete: oc
      .route({ method: 'DELETE', path: '/v1/blueprints/{blueprint}', spec: markHighRisk })
      .input(deleteBlueprintInputSchema)
      .output(z.void()),
  },
  entities: {
    create: oc
      .route({ method: 'POST', path: '/v1/blueprints/{blueprint}/entities' })
      .input(createEntityInputSchema)
      .output(entityOutputSchema),
    list: oc
      .route({ method: 'GET', path: '/v1/blueprints/{blueprint}/entities' })
      .input(listEntitiesInputSchema)
      .output(entityListOutputSchema),
    query: oc
      .route({
        method: 'POST',
        path: '/v1/blueprints/{blueprint}/entities/search',
        spec: (operation) => ({
          ...operation,
          requestBody: {
            ...operation.requestBody,
            content: withJsonExample(operation.requestBody, QUERY_EXAMPLE),
          },
        }),
      })
      .input(queryEntitiesInputSchema)
      .output(entityListOutputSchema),
    computed: oc
      .route({ method: 'POST', path: '/v1/blueprints/{blueprint}/entities/computed' })
      .input(computedValuesInputSchema)
      .output(computedValuesOutputSchema),
    get: oc
      .route({ method: 'GET', path: '/v1/blueprints/{blueprint}/entities/{entity}' })
      .input(getEntityInputSchema)
      .output(entityOutputSchema),
    upsert: oc
      .route({ method: 'PUT', path: '/v1/blueprints/{blueprint}/entities/{entity}' })
      .input(upsertEntityInputSchema)
      .output(upsertEntityOutputSchema),
    delete: oc
      .route({
        method: 'DELETE',
        path: '/v1/blueprints/{blueprint}/entities/{entity}',
        inputStructure: 'detailed',
        spec: markHighRisk,
      })
      .input(deleteEntityInputSchema)
      .output(z.void()),
    writeStatus: oc
      .route({ method: 'PUT', path: '/v1/blueprints/{blueprint}/entities/{entity}/status' })
      .input(writeEntityStatusInputSchema)
      .output(entityOutputSchema),
    listRelated: oc
      .route({ method: 'GET', path: '/v1/blueprints/{blueprint}/entities/{entity}/related' })
      .input(listRelatedInputSchema)
      .output(listRelatedOutputSchema),
  },
  search: {
    entities: oc
      .route({ method: 'GET', path: '/v1/search/entities' })
      .input(searchEntitiesInputSchema)
      .output(searchEntitiesOutputSchema),
  },
  blueprintPermissions: {
    get: oc
      .route({ method: 'GET', path: '/v1/blueprints/{blueprint}/permissions' })
      .input(customizedBlueprintInputSchema)
      .output(permissionsOutputSchema),
    set: oc
      .route({ method: 'PUT', path: '/v1/blueprints/{blueprint}/permissions', spec: markHighRisk })
      .input(setPermissionsInputSchema)
      .output(permissionsOutputSchema),
    explain: oc
      .route({ method: 'POST', path: '/v1/blueprints/{blueprint}/permissions/explain' })
      .input(explainPermissionsInputSchema)
      .output(explainPermissionsOutputSchema),
  },
  layouts: {
    get: oc
      .route({ method: 'GET', path: '/v1/blueprints/{blueprint}/layout' })
      .input(customizedBlueprintInputSchema)
      .output(layoutOutputSchema),
    set: oc
      .route({ method: 'PUT', path: '/v1/blueprints/{blueprint}/layout' })
      .input(setLayoutInputSchema)
      .output(layoutOutputSchema),
    reset: oc
      .route({ method: 'DELETE', path: '/v1/blueprints/{blueprint}/layout' })
      .input(customizedBlueprintInputSchema)
      .output(z.void()),
  },
  views: {
    list: oc
      .route({ method: 'GET', path: '/v1/blueprints/{blueprint}/views' })
      .input(customizedBlueprintInputSchema)
      .output(savedViewListOutputSchema),
    create: oc
      .route({ method: 'POST', path: '/v1/blueprints/{blueprint}/views' })
      .input(createSavedViewInputSchema)
      .output(savedViewOutputSchema),
    get: oc
      .route({ method: 'GET', path: '/v1/views/{view}' })
      .input(savedViewInputSchema)
      .output(savedViewOutputSchema),
    update: oc
      .route({ method: 'PUT', path: '/v1/views/{view}' })
      .input(updateSavedViewInputSchema)
      .output(savedViewOutputSchema),
    delete: oc
      .route({ method: 'DELETE', path: '/v1/views/{view}' })
      .input(savedViewInputSchema)
      .output(z.void()),
  },
  appearance: {
    get: oc
      .route({ method: 'GET', path: '/v1/appearance' })
      .input(z.object({}))
      .output(appearanceOutputSchema),
    set: oc
      .route({ method: 'PUT', path: '/v1/appearance' })
      .input(setAppearanceInputSchema)
      .output(appearanceOutputSchema),
  },
  scorecards: {
    list: oc
      .route({ method: 'GET', path: '/v1/scorecards' })
      .input(
        z.strictObject({
          blueprint: z.string().optional(),
          pageSize: queryIntegerSchema.optional(),
          cursor: z.string().optional(),
        }),
      )
      .output(scorecardListOutputSchema),
    create: oc
      .route({ method: 'POST', path: '/v1/blueprints/{blueprint}/scorecards' })
      .input(createScorecardInputSchema)
      .output(scorecardOutputSchema),
    get: oc
      .route({ method: 'GET', path: '/v1/blueprints/{blueprint}/scorecards/{scorecard}' })
      .input(scorecardInputSchema)
      .output(scorecardOutputSchema),
    update: oc
      .route({ method: 'PUT', path: '/v1/blueprints/{blueprint}/scorecards/{scorecard}' })
      .input(
        createScorecardInputSchema.extend({
          scorecard: z.string(),
          expectedVersion: z.number().int(),
        }),
      )
      .output(scorecardOutputSchema),
    delete: oc
      .route({ method: 'DELETE', path: '/v1/blueprints/{blueprint}/scorecards/{scorecard}' })
      .input(scorecardInputSchema)
      .output(z.void()),
    summary: oc
      .route({ method: 'GET', path: '/v1/blueprints/{blueprint}/scorecards/{scorecard}/summary' })
      .input(scorecardInputSchema)
      .output(scorecardSummaryOutputSchema),
    ofEntity: oc
      .route({ method: 'GET', path: '/v1/blueprints/{blueprint}/entities/{entity}/scorecards' })
      .input(z.strictObject({ blueprint: z.string(), entity: z.string() }))
      .output(entityScorecardsOutputSchema),
    levels: oc
      .route({ method: 'POST', path: '/v1/blueprints/{blueprint}/entities/scorecards' })
      .input(z.strictObject({ blueprint: z.string(), entities: z.array(z.string()) }))
      .output(entityLevelsOutputSchema),
  },
  ruleDeadlines: {
    ofEntity: oc
      .route({ method: 'GET', path: '/v1/blueprints/{blueprint}/entities/{entity}/deadlines' })
      .input(z.strictObject({ blueprint: z.string(), entity: z.string() }))
      .output(entityDeadlinesOutputSchema),
    list: oc
      .route({ method: 'GET', path: '/v1/blueprints/{blueprint}/scorecards/{scorecard}/deadlines' })
      .input(
        scorecardInputSchema.extend({
          late: queryBooleanSchema.optional(),
          mine: queryBooleanSchema.optional(),
          pageSize: queryIntegerSchema.optional(),
          cursor: z.string().optional(),
        }),
      )
      .output(ruleDeadlineListOutputSchema),
  },
  ruleExceptions: {
    ask: oc
      .route({ method: 'POST', path: '/v1/blueprints/{blueprint}/entities/{entity}/exceptions' })
      .input(
        z.strictObject({
          blueprint: z.string(),
          entity: z.string(),
          scorecard: z.string(),
          rule: z.string(),
          reason: z.string(),
          until: z.string(),
        }),
      )
      .output(exceptionOutputSchema),
    list: oc
      .route({
        method: 'GET',
        path: '/v1/blueprints/{blueprint}/scorecards/{scorecard}/exceptions',
      })
      .input(
        scorecardInputSchema.extend({
          pageSize: queryIntegerSchema.optional(),
          cursor: z.string().optional(),
        }),
      )
      .output(ruleExceptionListOutputSchema),
    waiting: oc
      .route({ method: 'GET', path: '/v1/exceptions/waiting' })
      .input(z.strictObject({}))
      .output(waitingExceptionsOutputSchema),
    withdraw: oc
      .route({ method: 'POST', path: '/v1/exceptions/{exception}/withdraw' })
      .input(exceptionInputSchema)
      .output(exceptionOutputSchema),
    approve: oc
      .route({ method: 'POST', path: '/v1/exceptions/{exception}/approve' })
      .input(exceptionInputSchema)
      .output(exceptionOutputSchema),
    reject: oc
      .route({ method: 'POST', path: '/v1/exceptions/{exception}/reject' })
      .input(exceptionInputSchema)
      .output(exceptionOutputSchema),
    revoke: oc
      .route({ method: 'POST', path: '/v1/exceptions/{exception}/revoke' })
      .input(exceptionInputSchema)
      .output(exceptionOutputSchema),
  },
  auditLog: {
    list: oc
      .route({ method: 'POST', path: '/v1/audit-log/search' })
      .input(
        z.strictObject({
          kinds: z.array(z.enum(AUDIT_KINDS)).min(1).optional(),
          actions: z.array(z.enum(AUDIT_ACTIONS)).min(1).optional(),
          author: z.strictObject({ type: actorTypeOutputSchema, id: z.string() }).optional(),
          blueprint: z.string().optional(),
          resource: z.string().optional(),
          from: z.string().optional(),
          to: z.string().optional(),
          pageSize: z.number().int().optional(),
          cursor: z.string().optional(),
        }),
      )
      .output(entityHistoryOutputSchema.extend({ searchedUntil: z.string().optional() })),
    ofEntity: oc
      .route({ method: 'GET', path: '/v1/blueprints/{blueprint}/entities/{entity}/history' })
      .input(
        z.strictObject({
          blueprint: z.string(),
          entity: z.string(),
          pageSize: queryIntegerSchema.optional(),
          cursor: z.string().optional(),
        }),
      )
      .output(entityHistoryOutputSchema),
  },
  scorecardGroups: {
    list: oc
      .route({ method: 'GET', path: '/v1/scorecard-groups' })
      .input(z.strictObject({}))
      .output(scorecardGroupListOutputSchema),
    create: oc
      .route({ method: 'POST', path: '/v1/scorecard-groups' })
      .input(createScorecardGroupInputSchema)
      .output(scorecardGroupOutputSchema),
    get: oc
      .route({ method: 'GET', path: '/v1/scorecard-groups/{group}' })
      .input(z.strictObject({ group: z.string() }))
      .output(scorecardGroupOutputSchema),
    update: oc
      .route({ method: 'PUT', path: '/v1/scorecard-groups/{group}' })
      .input(
        createScorecardGroupInputSchema.extend({
          group: z.string(),
          expectedVersion: z.number().int(),
        }),
      )
      .output(scorecardGroupOutputSchema),
    delete: oc
      .route({ method: 'DELETE', path: '/v1/scorecard-groups/{group}' })
      .input(z.strictObject({ group: z.string() }))
      .output(z.void()),
  },
  teams: {
    create: oc
      .route({ method: 'POST', path: '/v1/teams' })
      .input(createTeamInputSchema)
      .output(entityOutputSchema),
    update: oc
      .route({ method: 'PUT', path: '/v1/teams/{team}' })
      .input(updateTeamInputSchema)
      .output(entityOutputSchema),
    delete: oc
      .route({ method: 'DELETE', path: '/v1/teams/{team}', spec: markHighRisk })
      .input(teamInputSchema)
      .output(z.void()),
    addMember: oc
      .route({ method: 'POST', path: '/v1/teams/{team}/members', spec: markHighRisk })
      .input(teamMemberInputSchema)
      .output(teamMembershipOutputSchema),
    removeMember: oc
      .route({ method: 'POST', path: '/v1/teams/{team}/members/remove', spec: markHighRisk })
      .input(teamMemberInputSchema)
      .output(teamMembershipOutputSchema),
  },
});

/**
 * The typed client of `catalogContract` (003 Q62). Exported here so that
 * `@tayzu/web` can name its oRPC client type without depending on
 * `@orpc/contract` itself. Type-only: no runtime export is added.
 */
export type CatalogContractClient = ContractRouterClient<typeof catalogContract>;
