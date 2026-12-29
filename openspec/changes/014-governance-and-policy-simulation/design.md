# Design: 014-governance-and-policy-simulation

## Context

`002` wrote the permissions of the entities in one Cerbos policy, the same for every blueprint and organization: an administrator
and a moderator can do everything; a member registers and changes what has no owner or is of their teams, and deletes what they
created; everybody reads. The roadmap gave to `002` the permissions of each blueprint, and nothing stores them.

Port has them in the blueprint: `register`, `unregister`, `update`, `updateProperties` and `updateRelations`, each with `roles`,
`teams`, `users` and `ownedByTeam`. Its simulator takes a person, an operation and an entity, and answers with the check that
gives the access, also for a form that is not saved.

## Goals / Non-Goals

- **Goals**: an organization decides who writes what, and an administrator can explain a "no".
- **Non-Goals**: to hide data, and to write policies in Cerbos from the screen: the policy is of Tayzu, and the lists are data.

## Decisions

### D1. The permissions of a blueprint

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

- The names of Port. `roles` can only have `member`: an administrator and a moderator of the blueprint always can, so nobody
  locks everybody out. An empty list is only for them.
- **A list replaces the general rule of that action**, and an action with none keeps it. So with `roles: ["member"]` in `register`,
  a member registers an entity of any team; today they cannot.
- `ownedByTeam` is who belongs to the owning team, as today. To give an entity to another team, the list has to allow both.
- A locked entity is still only for an administrator (`002`).
- Up to 20 teams and 50 people in each list, and 50 properties and relations with one.
- A name that does not exist is refused when it is saved. If the team, the person or the property is deleted later, the list
  stays as it is, gives nothing to anybody, and the page says it: a property that comes back is protected again.
- `_user`, `_team` and the rest of the system blueprints cannot have them: they have rules of their own.

### D2. The list of a property

- **Who can change a value is who is in the list of its property, and without one, who can change the entity.** One rule, for both
  uses: to protect `tier`, and to open only `oncall`.
- In Port the general `update` wins, and the lists of the properties do nothing when it is there. Its documents say two things about
  it, and a list that protects nothing is a surprise.
- What counts is **what changes**: the service compares what is sent with what is stored, so a tool that sends the whole entity
  with the same value is not refused. To take a value out is to change it. When it is registered, every value that is
  sent counts, and a default of the blueprint does not.
- To delete an entity that others point to and take it out of them changes their relation, so its list counts there too.
- Who is only in the list of a property can send nothing else: not the title, the owner or another property.
- Everything or nothing: one that is refused refuses the write, and the answer has the names of the properties, never the values.

### D3. The decision

- **Cerbos decides, with the lists as attributes**, as for the workflows (`006` D6): `isListed`, `permittedRoles`,
  `permittedTeams`, `namedUser` and `permitsOwner`. The email of a person never leaves: only if they are named.
- `isListed` is required in the rules of a member for `create`, `update` and `delete`: a request that forgot it is denied.
- A property is the new action `set_value`, one resource for each different list, in the same request.
- The lists are read with the attributes of the entity. After the write takes its lock, the version of the permissions and the
  values that have a list are compared again, and a difference refuses the write, as for the owner today.
- The integrations and the workflows write as moderators of the blueprints that an administrator named for them, so the lists do not
  stop them. Who can launch a workflow is in the workflow.
- An agent and a service account pass by the same rules as a person: no code looks at the type of the actor.

### D4. The reason

- `POST /v1/blueprints/{blueprint}/permissions/explain` with a person or a service account, an entity or none, and permissions that
  are not saved or none. It answers, for `register`, `update`, `unregister` and each property with a list: yes or no, and why.
- **The reason is the rule of the policy that decided.** Each rule of `catalog_entity` has an output with its name, which Cerbos
  returns with the decision (tried with the version of Tayzu). There is no second copy of the rules to keep equal.
- The reasons: administrator, moderator, the role, the team, the person, the owning team, the general rule, they created it, it is
  locked, and not in the list.
- The roles, the teams and the blueprints that somebody moderates are read by the code of the sign-in. Somebody disabled can do
  nothing, and the answer says so.
- It is a read: no decision is recorded as denied, and the audit says who asked, about which blueprint, and not about whom.

### D5. Who can

- Only an administrator sees, changes and asks for the permissions, in the policy of `catalog_blueprint`: they are part of the
  blueprint, and who edits it is an administrator. In Port a moderator can too.
- To change them needs a recent second factor, as the other changes of who can do what (`002` D4).
- Each change is in the audit log with the names of the actions that changed, without people.

### D6. The screens

- _Permissions_, a tab in the editor of a blueprint: for each action, "The general rule", with its text, or a list. Then the
  properties and relations with one, and to add another. Teams and people are chosen, not written. It has its own Save.
- At its side, _Check a person_: a person, an entity or none, and the answer with what is on the screen, saved or not.
- The button to delete an entity follows the permissions, as today.

### D7. What is not here

- **Who sees what**: to hide an entity or a property has to reach the search, the relations, the calculated properties, the numbers of the
  scorecards, the history and what a workflow gets. It is a new change, `062-catalog-read-permissions`.
- **"View as" somebody else**: it is a session of another person, with its own security review. A new change, `063-view-as`.
- The permissions of pages go with the pages (`020`), to stop what comes from MCP with MCP (`026`), and to write them by asking an
  AI with the assistant (`030`). Who edits and who launches a workflow are already apart (`006`).
- A condition that compares the person with the entity (`policy` of Port): the lists are enough to start, and it needs the properties
  of the person in the request. Ticket T1.
- To ask for everybody at once: one request to Cerbos for each person. Ticket T2.

### D8. The table

`catalog_blueprint_permissions`: `tenant_id`, `blueprint_id` (deleted with it), `permissions` (`jsonb`), `version`, and who changed it
and when. One row for each blueprint that has them; row-level security forced, in the purge. It is not a column of the blueprint, so
that saving a definition never deletes them.

## Observability contract

| Kind | Name | What |
|---|---|---|
| Span | `catalog.blueprint.permissions.get`, `.set`, `.explain` | By the pipeline |
| Span attribute | `tayzu.catalog.permissions.listed` | How many lists the permissions have |
| Audit | `catalog.audit.mutation` | `blueprint.permissions.set`, with the names of the actions that changed |
| Existing | `tayzu.authz.decisions` | A `set_value` counts as one more action |

No name of a person, team or property is in a span or a metric.

## Risks

- **A list that somebody trusts and does not protect**: the tests go over every write of the service (register, upsert, status, delete
  and take out of others, batches) with one list for each action.
- **More work for each write**: one more table in a query that exists, and one resource for each different list. T3 measures it before
  the web.
- A person with the same email after being deleted is in the lists again. The page shows who does not exist, to clean it.

## Tickets

- T1: a condition that compares the person and the entity.
- T2: to know who gains and who loses with a change.
- T3: the cost of a write with 50 properties with a list, and of a sync in batches without one: under 5 % more.

## Resolved decisions

| # | Question | Decision |
|---|---|---|
| Q1 | What is in this change | **Approved by the human in chat** (2026-12-29, Checkpoint 1): who writes, and the reason. Who sees is `062`, and "view as" is `063` (D27 of `project.md`) |
| Q2 | A list of a property against the one of the entity | **Approved** (2026-12-29): the one of the property decides (D2) |
| Q3 | Who changes the permissions | **Approved** (2026-12-29): only administrators (D5) |
| Q4 | The pull request | **Approved** (2026-12-29): to `master`, and merged when CI is green |
