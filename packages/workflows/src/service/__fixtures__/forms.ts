/**
 * Forms that answer to what is written, and entities for their lists (010 tasks 3.6 and 4.1 to 4.4).
 * Import `workflow-world.js` first: it registers the telemetry.
 */
import { createEntityService } from '@tayzu/catalog';

import type { Json } from '../../definition/__fixtures__/definition.js';
import { person, type Caller, type WorkflowWorld } from './workflow-world.js';

export const TEXT = { type: 'string' };
export const NUMBER = { type: 'number' };
export const SERVICE = { type: 'string', format: 'entity', blueprint: 'service' };
export const ENVIRONMENT = { type: 'string', format: 'entity', blueprint: 'environment' };
export const FOR_MEMBERS = { permissions: { roles: ['member'] } };

export const query = (jqQuery: string): Json => ({ jqQuery });
export const rule = (constraint: string, message: string): Json => ({ constraint, message });
export const where = (...rules: readonly Json[]): Json => ({ combinator: 'and', rules });
export const ofService = (value: unknown): Json =>
  where({ relation: 'service', operator: '=', value });

/** "Environment" only takes the ones of the service that was chosen. */
export const ENVIRONMENTS: Json = {
  properties: {
    service: SERVICE,
    environment: { ...ENVIRONMENT, dataset: ofService(query('.form.service')) },
  },
  order: ['service', 'environment'],
};

/** "Reason" is only visible when "Environment" is production. */
export const REASON: Json = {
  properties: {
    environment: TEXT,
    reason: { ...TEXT, visible: query('.form.environment == "production"') },
  },
  order: ['environment', 'reason'],
};

export const RULE = 'The maximum is less than the minimum';
export const RANGE: Json = {
  properties: { min: NUMBER, max: NUMBER },
  validations: [rule('.form.max >= .form.min', RULE)],
};

/** Who made the environments, except `api-hidden`. */
export const MAKER = 'ana';

/**
 * A tenant with the services `api` and `web`, and the environments `api-test`, `api-prod`,
 * `web-test` and `api-hidden`, which somebody else made.
 */
export async function openFormTenant(world: WorkflowWorld) {
  const { admin, tenantId } = await world.openTenant();
  await world.blueprints.create(admin, {
    identifier: 'environment',
    title: { en: 'Environment' },
    schema: { properties: {}, required: [] },
    relations: { service: { title: { en: 'Service' }, target: 'service' } },
  });
  const entities = createEntityService({ pool: world.pool, authz: world.authz });
  const as = (id: string): Caller => ({ ...admin, actor: { type: 'user', id } });
  const create = (identifier: string, service: string, by = MAKER) =>
    entities.create(as(by), {
      blueprint: 'environment',
      identifier,
      title: identifier,
      spec: { properties: {}, relations: { service } },
    });
  await create('api-test', 'api');
  await create('api-prod', 'api');
  await create('web-test', 'web');
  await create('api-hidden', 'api', 'eva');
  return {
    tenantId,
    admin,
    member: person(tenantId, { role: 'member' }),
    /** It is of another service from now on. */
    async move(identifier: string, service: string): Promise<void> {
      await entities.delete(admin, { blueprint: 'environment', identifier });
      await create(identifier, service);
    },
  };
}
