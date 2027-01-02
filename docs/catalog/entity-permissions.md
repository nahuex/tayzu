# Who writes the entities of a blueprint

An administrator decides who registers, changes and deletes the entities of a blueprint, and who changes each of its
properties and relations. It is change
[`014-governance-and-policy-simulation`](../../openspec/changes/archive/2026-12-29-014-governance-and-policy-simulation/design.md), and why it
is made like this is in [ADR-0052](../adr/0052-lists-as-data-of-one-policy.md). Who **sees** an entity does not change:
every member sees them all.

## The general rule

It is what counts while there is no list:

| To       | A member can                                    |
| -------- | ----------------------------------------------- |
| Register | An entity of a team of theirs, or with no owner |
| Change   | One of a team of theirs, or with no owner       |
| Delete   | One that they created                           |

Administrators, and the moderators of the blueprint, always can. That is why they are not in the lists, and why nobody can
lock everybody out. Only an administrator changes a **locked** entity, and no list opens it.

## A list

```json
{
  "entities": {
    "register": { "teams": ["platform"] },
    "update": { "roles": ["member"], "ownedByTeam": true },
    "unregister": { "users": ["ana@example.com"] },
    "updateProperties": { "tier": { "teams": ["security"] } },
    "updateRelations": { "environment": { "ownedByTeam": true } }
  }
}
```

- **It takes the place of the general rule** of that action. An empty one is only for administrators and moderators.
- `ownedByTeam` is who belongs to the team that owns the entity, as it is stored. To register, the team that will own it.
- **The list of a property says who changes its value**, whoever can change the entity. It protects `tier`, and it also
  opens only `oncall` to somebody who can change nothing else.
- **What counts is what changes.** A tool that sends the whole entity with the same value of `tier` is not refused. To take a
  value out is to change it. For a relation, an empty list is the same as no value.
- **To give an entity to another team** still needs the general rule on both sides, unless `ownerTeam` has its own list. If
  not, anybody could make an entity theirs and then change what is for its team.
- To delete an entity and take it out of the ones that point to it changes their relations, so the list of each one counts.
- A write that is refused changes nothing. The answer is `AUTH_FORBIDDEN` with the names in `data.fields`
  (`/spec/properties/tier`), never the values.

The limits are 20 teams and 50 people in each list, and 50 properties and relations with one. A name that does not exist is
refused when it is saved. If it is deleted later, the list stays, gives nothing to anybody, and the page says so. Somebody who comes
back with the same email, or a team with the same identifier, is in the list again.

A service account is a member: it is in `roles`, and cannot be named yet. The blueprints of Tayzu, such as `_team`, have rules of their own and take no lists.

If what is saved cannot be read, only administrators and moderators write there. The page says so, and to save again repairs it.
A write waits 5 seconds at most for Cerbos, and then it fails and changes nothing.

**Workflows and integrations** write as moderators of the blueprints that an administrator chose for them, so the lists do not stop them.
The page names the workflows that write in the blueprint. Who can start each one is in
[the workflow](../workflows/README.md).

## In the app

The tab "Permissions" of [the editor of a blueprint](blueprint-editor.md) has the three actions, the properties and relations
with a list, and its own "Save permissions". To save asks for a recent verification, as every change of who can do what.

"Check a person" is at its side. It takes a person or a service account, and an entity or none, and says what they could do and
**why**, with what is on the page even if it is not saved. With no entity, it is about one that nobody owns and that somebody else created.

| Reason                                         | What it means                                  |
| ---------------------------------------------- | ---------------------------------------------- |
| `admin`, `moderator`                           | They always can                                |
| `member_role`, `team`, `person`, `owning_team` | What of the list has them                      |
| `general`                                      | The general rule: it lets them, or it does not |
| `creator`                                      | They created it                                |
| `locked`                                       | Only an administrator changes it               |
| `not_listed`                                   | There is a list, and they are not in it        |
| `disabled`                                     | They cannot sign in                            |

The reason is the rule of the policy that decided, as Cerbos tells it: there is no second copy of the rules.

## API

| Route                                                 | What it does                                                                           |
| ----------------------------------------------------- | -------------------------------------------------------------------------------------- |
| `GET /v1/blueprints/{blueprint}/permissions`          | The lists, their version, and the names that do not exist any more                     |
| `PUT /v1/blueprints/{blueprint}/permissions`          | Saves them all, with `expectedVersion` from the second time. Needs a step-up           |
| `POST /v1/blueprints/{blueprint}/permissions/explain` | What a person could do, and why. With `permissions`, over those and not the saved ones |

The three are only for administrators. To take every list out, save `{ "entities": {} }`.

## When it is decided

With lists, the write takes its locks first, works out what changes, asks Cerbos once about all of it, and then writes. Nothing
can change between the decision and the write. To save permissions waits for the writes that are on their way.

If the stored lists cannot be read, it counts as a list with nobody: administrators and moderators still write, and nobody else.

The policy and the API are released together: a request that does not say whether there is a list is denied. The Cerbos of each
app goes in the same revision as the app, so it is so in every deployment. Do not update one of them alone.

## Telemetry

| Signal                                                        | What it has                                                                        |
| ------------------------------------------------------------- | ---------------------------------------------------------------------------------- |
| Spans `catalog.blueprint.permissions.get`, `.set`, `.explain` | `tayzu.catalog.permissions.listed`: how many lists there are                       |
| `catalog.audit.mutation`, of a `blueprint_permissions`        | The actions that changed, and the internal ids that enter or leave. Never an email |
| `catalog.audit.permissions_explained`                         | Who asked, about which blueprint, and the internal id of whom                      |

In the decision log of Cerbos, the requests of `explain` have an id that starts with `explain-`, so they are not taken for real writes.
