/** The check of an operation about one entity that only needs to see it. */
import { RESOURCE_KINDS } from '@tayzu/authz';

import { loadEntityAuthzAttributes } from './entity-authz-attributes.js';
import { GENERAL_RULE, loadEntityLists } from './entity-permissions.js';
import {
  type AuthorizationDeclaration,
  type DefineCatalogOperationOptions,
  inputString,
  maskUserIdentifier,
} from './pipeline.js';

export interface EntityInput {
  readonly blueprint: string;
  readonly entity: string;
}

type LoadAttributes = NonNullable<
  DefineCatalogOperationOptions<EntityInput, unknown>['loadAttributes']
>;

/** The check of one that needs to change it, with the list of `update` of its blueprint (014 design D3). */
export const entityUpdateCheck = {
  loadAttributes: (async (params) => {
    const { ctx, client, input } = params;
    const stored = await entityViewCheck.loadAttributes(params);
    const listsOf = await loadEntityLists(ctx, client, [inputString(input, 'blueprint')]);
    return stored && { ...stored, ...listsOf(input.blueprint).ofAction('update') };
  }) satisfies LoadAttributes,
  authorization: (params: { readonly input: EntityInput }): AuthorizationDeclaration => {
    const view = entityViewCheck.authorization(params);
    return { ...view, action: 'update', attributes: { ...view.attributes, ...GENERAL_RULE } };
  },
};

export const entityViewCheck = {
  loadAttributes: (({ ctx, client, input: { blueprint, entity: identifier } }) =>
    loadEntityAuthzAttributes({
      ctx,
      client,
      input: { blueprint, identifier },
    })) satisfies LoadAttributes,
  authorization: ({ input }: { readonly input: EntityInput }): AuthorizationDeclaration => {
    const blueprint = inputString(input, 'blueprint');
    return {
      kind: RESOURCE_KINDS.catalogEntity,
      action: 'view',
      resourceId: maskUserIdentifier(blueprint, inputString(input, 'entity')),
      attributes: { blueprintId: blueprint },
    };
  },
};
