# ADR-0037: A sync deletes only what it created and did not find

- **Status**: Accepted
- **Date**: 2026-12-23
- **Change**: [`004-integrations-sdk-core`](../../openspec/changes/archive/2026-12-26-004-integrations-sdk-core/design.md) (design D5 and D8; Resolved decisions Q3 and Q7)

## Context

A full sync reads everything that the mapping names in GitHub and writes it in the
catalog. What is no longer in GitHub has to leave the catalog too, or the catalog
stops being true.

Deleting is the part that can do harm. A read that fails in the middle looks like
an empty source. A repository that lost its access looks like a deleted one. And
the same blueprint can have entities that a person wrote.

## Decision

1. **An integration owns what it created.** `integration_entity` records each entity
   that an integration wrote, and whether it created it. A sync can update an
   entity that a person made, and never deletes it. Before it deletes one, the
   author of the entity must be the integration too.
2. **It deletes only after a complete read.** When any resource failed, or an object
   could not be identified, the sync deletes nothing and says why.
3. **It reads twice.** Pages move while they are read. When something is missing, the
   sync reads the resources of that blueprint again, and deletes only what is
   missing in both.
4. **Many deletions need a person.** When more than 5 entities would go, and they are
   more than half of what the integration created, it deletes none. An
   administrator can ask for a sync that accepts them.
5. **An object with a problem is still in the source.** Its entity is not changed and
   not deleted.
6. **Only the blueprints of the mapping count.** The entities of a blueprint that
   leaves the mapping stay.
7. **The rules of the catalog still apply.** A locked entity stays. One that another
   entity needs stays. Both are problems of the sync. The sync writes with the
   identity of the integration, through the same pipeline and policies as a person.
8. **Disconnecting deletes no entity.** The runs and the records of the integration
   go; the catalog stays as it is.

## Alternatives considered

- **To delete everything of the blueprint that was not seen.** Rejected: it deletes
  what people wrote.
- **To delete the entities when an integration is disconnected.** Rejected by the
  human (Q7).

## Consequences

- A small organization can always lose up to 5 entities in a sync, with no question.
- After an account is connected again, the entities of the first connection belong to
  nobody: the new integration updates them, and never deletes them.
- An App that lost a permission leaves old entities in the catalog until somebody
  repairs it. The sync says so.
- What each reason means, and what to do, is in
  [Operations](../integrations/operations.md#reasons-of-a-sync).
