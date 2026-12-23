# Teams

A team owns things in the catalog, and its members can edit what it owns. The design is
OpenSpec change
[`053-teams-and-membership`](../../openspec/changes/archive/2026-12-23-053-teams-and-membership/design.md),
and the decision is [ADR-0035](../adr/0035-teams-and-membership.md).

## Who may manage teams

Only an administrator of the organization, in **User menu > Teams** (`/settings/teams`).
For anyone else the menu has no such item, and the page is the not-found page. The server
makes this decision, not the app. Being in a team does not let a person manage it.

Everyone in the organization can see the teams and their people in the catalog.

## The operations

| Operation       | Route                                  | Recent verification |
| --------------- | -------------------------------------- | ------------------- |
| Create a team   | `POST /v1/teams`                       | No                  |
| Change a team   | `PUT /v1/teams/{team}`                 | No                  |
| Delete a team   | `DELETE /v1/teams/{team}`              | Yes                 |
| Add a person    | `POST /v1/teams/{team}/members`        | Yes                 |
| Remove a person | `POST /v1/teams/{team}/members/remove` | Yes                 |

A recent verification is one from the last five minutes. The app asks for it when it is
missing.

- The person goes in the body, `{ "user": "ana@example.com" }`, and never in the address.
- To change a team, send the version you read. If someone changed it since, the answer is
  `CATALOG_VERSION_CONFLICT`. A change without a description removes it.
- To add someone who is in the team, or to remove someone who is not, succeeds and
  answers `{ "changed": false }`.
- There is no operation to read. A team is an entity of `_team`, and its members are the
  `_user` entities whose relation `teams` names it:

```json
{
  "filter": {
    "combinator": "and",
    "rules": [{ "relation": "teams", "operator": "=", "value": "payments" }]
  }
}
```

The entity routes refuse to write `_team` and `_user`, for an administrator too.

## What a team can have

| Part                     | Limit                                                                             |
| ------------------------ | --------------------------------------------------------------------------------- |
| Identifier               | As every entity, but with no `/`. It cannot change, and is never `_` or only dots |
| Title                    | 1 to 256 characters                                                               |
| Description              | Up to 500 characters                                                              |
| Teams of a person        | 50                                                                                |
| Teams in an organization | 500                                                                               |

A service account or a disabled person cannot join a team. A person who is disabled stays
in their teams, and can be removed.

## What a membership gives

- The members can edit the entities whose relation `ownerTeam` names the team, and can
  create new ones for it. See
  [Authentication and authorization](auth-and-rbac.md).
- "My teams" in a filter means the teams of the person who reads. See
  [Search and query](search-and-query.md).
- Both apply from the person's next request, with no new sign-in. When they leave a team,
  they lose both in the same way.

The relation `ownerTeam` of a blueprint points at `_team` and holds one team. Another
target, or many, is refused. An entity whose stored owner is not a team is open only to
administrators and moderators.

## Deleting a team

A team that owns something, or that another relation names, is not deleted. The answer has
up to ten names, and a number for what the caller may not see. Give those entities another
owner first.

Otherwise its members leave it, and it is deleted, all in one transaction. With more than
1,000 members, remove some first.

## What is recorded

Each change of members and each deletion writes a security event, with who asked for it,
and the change is in the history of the entity. Neither has an email, a title or a
description. The names are in [Catalog core](catalog-core.md#telemetry).

## An environment that already exists

`_user` and `_team` get their new relation and property from the job
`backfill-user-blueprint`. Run it after the release, once for each environment. Until then,
adding a member fails with `CATALOG_VALIDATION_FAILED`. A second run changes nothing.
