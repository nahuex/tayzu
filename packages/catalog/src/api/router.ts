/**
 * The catalog oRPC router (task 9.1; design D2, D3, D11). Implements
 * `catalogContract` by delegating to the given services. Tests call it
 * in-process through `createRouterClient(router, { context })` (design D2);
 * no Fastify listener mounts it before 002.
 *
 * `context` here is the raw, unvalidated, host-supplied value handed to the
 * client -- `defineCatalogOperation` (`../service/pipeline.js`) is the only
 * place that ever calls `parseCatalogContext` (design D3). Every service
 * call is wrapped by `run`, which converts a thrown error through
 * `./errors.js`'s `toApiError` before it leaves this module (task 9.2).
 *
 * `./contract.ts`'s path-level leaves (`blueprints.get`/`update`/`delete`,
 * every `entities.*` leaf but `create`/`list`/`query`) rename the OpenAPI route's
 * path-parameter field (`blueprint`, `entity`) back to the plain TS service
 * field (`identifier`) here, the other way around from the contract's own
 * `identifier` -> path-parameter rename. The `views.*` leaves on one view do
 * the same with `view` and the service's `id`.
 */
import { implement } from '@orpc/server';

import type { AppearanceService } from '../service/appearance.js';
import type { BlueprintService } from '../service/blueprints.js';
import type { EntityService } from '../service/entities.js';
import type { BlueprintPermissionsService } from '../service/blueprint-permissions.js';
import type { LayoutService } from '../service/layouts.js';
import type { SavedViewService } from '../service/saved-views.js';
import type { RuleDeadlineService } from '../service/rule-deadline-reads.js';
import type { RuleExceptionService } from '../service/rule-exceptions.js';
import type { AuditLogService } from '../service/audit-log.js';
import type { ScorecardGroupService } from '../service/scorecard-groups.js';
import type { ScorecardService } from '../service/scorecards.js';
import type { TeamService } from '../service/teams.js';
import { catalogContract } from './contract.js';
import { withApiErrors as run } from './errors.js';

export interface CatalogRouterServices {
  readonly blueprints: BlueprintService;
  readonly entities: EntityService;
  readonly blueprintPermissions: BlueprintPermissionsService;
  readonly layouts: LayoutService;
  readonly views: SavedViewService;
  readonly appearance: AppearanceService;
  readonly scorecards: ScorecardService;
  readonly ruleDeadlines: RuleDeadlineService;
  readonly ruleExceptions: RuleExceptionService;
  readonly auditLog: AuditLogService;
  readonly scorecardGroups: ScorecardGroupService;
  readonly teams: TeamService;
}

/** The raw, host-supplied context every leaf below forwards unvalidated (design D3). */
type RawContext = Record<string, unknown>;

export function createCatalogRouter(services: CatalogRouterServices) {
  const os = implement(catalogContract).$context<RawContext>();

  return {
    blueprints: {
      create: os.blueprints.create.handler(({ context, input }) =>
        run(() => services.blueprints.create(context, input)),
      ),
      list: os.blueprints.list.handler(({ context, input }) =>
        run(() => services.blueprints.list(context, input)),
      ),
      get: os.blueprints.get.handler(({ context, input }) =>
        run(() => services.blueprints.get(context, { identifier: input.blueprint })),
      ),
      update: os.blueprints.update.handler(({ context, input }) =>
        run(() =>
          services.blueprints.update(context, {
            identifier: input.blueprint,
            title: input.title,
            description: input.description,
            icon: input.icon,
            schema: input.schema,
            statusSchema: input.statusSchema,
            relations: input.relations,
            mirrorProperties: input.mirrorProperties,
            calculationProperties: input.calculationProperties,
            aggregationProperties: input.aggregationProperties,
            expectedVersion: input.expectedVersion,
          }),
        ),
      ),
      delete: os.blueprints.delete.handler(({ context, input }) =>
        run(() => services.blueprints.delete(context, { identifier: input.blueprint })),
      ),
    },
    entities: {
      create: os.entities.create.handler(({ context, input }) =>
        run(() => services.entities.create(context, input)),
      ),
      list: os.entities.list.handler(({ context, input }) =>
        run(() => services.entities.list(context, input)),
      ),
      query: os.entities.query.handler(({ context, input }) =>
        run(() => services.entities.query(context, input)),
      ),
      computed: os.entities.computed.handler(({ context, input }) =>
        run(() => services.entities.computed(context, input)),
      ),
      get: os.entities.get.handler(({ context, input }) =>
        run(() =>
          services.entities.get(context, { blueprint: input.blueprint, identifier: input.entity }),
        ),
      ),
      upsert: os.entities.upsert.handler(({ context, input }) =>
        run(() =>
          services.entities.upsert(context, {
            blueprint: input.blueprint,
            identifier: input.entity,
            title: input.title,
            icon: input.icon,
            spec: input.spec,
            mode: input.mode,
            expectedVersion: input.expectedVersion,
          }),
        ),
      ),
      delete: os.entities.delete.handler(({ context, input }) =>
        run(() =>
          services.entities.delete(context, {
            blueprint: input.params.blueprint,
            identifier: input.params.entity,
            detachReferences: input.query.detachReferences,
          }),
        ),
      ),
      writeStatus: os.entities.writeStatus.handler(({ context, input }) =>
        run(() =>
          services.entities.writeStatus(context, {
            blueprint: input.blueprint,
            identifier: input.entity,
            properties: input.properties,
            relations: input.relations,
            observedGeneration: input.observedGeneration,
            source: input.source,
          }),
        ),
      ),
      listRelated: os.entities.listRelated.handler(({ context, input }) =>
        run(() =>
          services.entities.listRelated(context, {
            blueprint: input.blueprint,
            identifier: input.entity,
            direction: input.direction,
            scope: input.scope,
            pageSize: input.pageSize,
            cursor: input.cursor,
          }),
        ),
      ),
    },
    search: {
      entities: os.search.entities.handler(({ context, input }) =>
        run(() => services.entities.search(context, input)),
      ),
    },
    blueprintPermissions: {
      get: os.blueprintPermissions.get.handler(({ context, input }) =>
        run(() => services.blueprintPermissions.get(context, input)),
      ),
      set: os.blueprintPermissions.set.handler(({ context, input }) =>
        run(() => services.blueprintPermissions.set(context, input)),
      ),
      explain: os.blueprintPermissions.explain.handler(({ context, input }) =>
        run(() => services.blueprintPermissions.explain(context, input)),
      ),
    },
    layouts: {
      get: os.layouts.get.handler(({ context, input }) =>
        run(() => services.layouts.get(context, input)),
      ),
      set: os.layouts.set.handler(({ context, input }) =>
        run(() => services.layouts.set(context, input)),
      ),
      reset: os.layouts.reset.handler(({ context, input }) =>
        run(() => services.layouts.reset(context, input)),
      ),
    },
    views: {
      list: os.views.list.handler(({ context, input }) =>
        run(() => services.views.list(context, input)),
      ),
      create: os.views.create.handler(({ context, input }) =>
        run(() => services.views.create(context, input)),
      ),
      get: os.views.get.handler(({ context, input }) =>
        run(() => services.views.get(context, { id: input.view })),
      ),
      update: os.views.update.handler(({ context, input }) =>
        run(() =>
          services.views.update(context, {
            id: input.view,
            name: input.name,
            config: input.config,
            expectedVersion: input.expectedVersion,
          }),
        ),
      ),
      delete: os.views.delete.handler(({ context, input }) =>
        run(() => services.views.delete(context, { id: input.view })),
      ),
    },
    appearance: {
      get: os.appearance.get.handler(({ context }) => run(() => services.appearance.get(context))),
      set: os.appearance.set.handler(({ context, input }) =>
        run(() => services.appearance.set(context, input)),
      ),
    },
    scorecards: {
      list: os.scorecards.list.handler(({ context, input }) =>
        run(() => services.scorecards.list(context, input)),
      ),
      create: os.scorecards.create.handler(({ context, input }) =>
        run(() => services.scorecards.create(context, input)),
      ),
      get: os.scorecards.get.handler(({ context, input }) =>
        run(() => services.scorecards.get(context, input)),
      ),
      update: os.scorecards.update.handler(({ context, input }) =>
        run(() => services.scorecards.update(context, input)),
      ),
      delete: os.scorecards.delete.handler(({ context, input }) =>
        run(() => services.scorecards.delete(context, input)),
      ),
      summary: os.scorecards.summary.handler(({ context, input }) =>
        run(() => services.scorecards.summary(context, input)),
      ),
      ofEntity: os.scorecards.ofEntity.handler(({ context, input }) =>
        run(() => services.scorecards.ofEntity(context, input)),
      ),
      levels: os.scorecards.levels.handler(({ context, input }) =>
        run(() => services.scorecards.levels(context, input)),
      ),
    },
    ruleDeadlines: {
      ofEntity: os.ruleDeadlines.ofEntity.handler(({ context, input }) =>
        run(() => services.ruleDeadlines.ofEntity(context, input)),
      ),
      list: os.ruleDeadlines.list.handler(({ context, input }) =>
        run(() => services.ruleDeadlines.list(context, input)),
      ),
    },
    ruleExceptions: {
      ask: os.ruleExceptions.ask.handler(({ context, input }) =>
        run(() => services.ruleExceptions.ask(context, input)),
      ),
      list: os.ruleExceptions.list.handler(({ context, input }) =>
        run(() => services.ruleExceptions.list(context, input)),
      ),
      waiting: os.ruleExceptions.waiting.handler(({ context, input }) =>
        run(() => services.ruleExceptions.waiting(context, input)),
      ),
      withdraw: os.ruleExceptions.withdraw.handler(({ context, input }) =>
        run(() => services.ruleExceptions.withdraw(context, input)),
      ),
      approve: os.ruleExceptions.approve.handler(({ context, input }) =>
        run(() => services.ruleExceptions.approve(context, input)),
      ),
      reject: os.ruleExceptions.reject.handler(({ context, input }) =>
        run(() => services.ruleExceptions.reject(context, input)),
      ),
      revoke: os.ruleExceptions.revoke.handler(({ context, input }) =>
        run(() => services.ruleExceptions.revoke(context, input)),
      ),
    },
    auditLog: {
      list: os.auditLog.list.handler(({ context, input }) =>
        run(() => services.auditLog.list(context, input)),
      ),
      ofEntity: os.auditLog.ofEntity.handler(({ context, input }) =>
        run(() => services.auditLog.ofEntity(context, input)),
      ),
    },
    scorecardGroups: {
      list: os.scorecardGroups.list.handler(({ context, input }) =>
        run(() => services.scorecardGroups.list(context, input)),
      ),
      create: os.scorecardGroups.create.handler(({ context, input }) =>
        run(() => services.scorecardGroups.create(context, input)),
      ),
      get: os.scorecardGroups.get.handler(({ context, input }) =>
        run(() => services.scorecardGroups.get(context, input)),
      ),
      update: os.scorecardGroups.update.handler(({ context, input }) =>
        run(() => services.scorecardGroups.update(context, input)),
      ),
      delete: os.scorecardGroups.delete.handler(({ context, input }) =>
        run(() => services.scorecardGroups.delete(context, input)),
      ),
    },
    teams: {
      create: os.teams.create.handler(({ context, input }) =>
        run(() => services.teams.create(context, input)),
      ),
      update: os.teams.update.handler(({ context, input }) =>
        run(() => services.teams.update(context, input)),
      ),
      delete: os.teams.delete.handler(({ context, input }) =>
        run(async () => {
          await services.teams.delete(context, input);
        }),
      ),
      addMember: os.teams.addMember.handler(({ context, input }) =>
        run(() => services.teams.addMember(context, input)),
      ),
      removeMember: os.teams.removeMember.handler(({ context, input }) =>
        run(() => services.teams.removeMember(context, input)),
      ),
    },
  };
}
