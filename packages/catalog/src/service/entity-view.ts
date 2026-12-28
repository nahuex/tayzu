/** The check of an operation about one entity that only needs to see it. */
import { RESOURCE_KINDS } from '@tayzu/authz';

import { loadEntityAuthzAttributes } from './entity-authz-attributes.js';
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
