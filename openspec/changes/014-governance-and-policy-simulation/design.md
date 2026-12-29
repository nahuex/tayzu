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
- `ownedByTeam` is who belongs to the owning team that is stored. In `register` it is the one that the entity would have.
- **To change the owner keeps the rule of `002` on both sides, besides the list of `update`**: the general rule has to let them change
  the entity with the old owner, and register one with the new owner. If not, anybody could make an entity theirs, and then change
  what is for its team. `ownerTeam` can have a list, which counts in place of all of it. As today, one with no owner can be claimed.
- Only an administrator changes a locked entity, and a list does not open it, the one of `locked` included. To delete it is as
  today (ticket T4).
- Up to 20 teams and 50 people in each list, and 50 properties and relations with one.
- A name that does not exist is refused when it is saved. If the team, the person or the property is deleted later, the list
  stays as it is, gives nothing to anybody, and the page says it: a property that comes back is protected again.
- `users` has people. A service account is a member: it is in `roles`, and cannot be named yet (ticket T5).
- `_user`, `_team` and the rest of the system blueprints cannot have them: they have rules of their own.

### D2. The list of a property

- **Who can change a value is who is in the list of its property, and without one, who can change the entity.** One rule, for both
  uses: to protect `tier`, and to open only `oncall`.
- In Port the general `update` wins, and the lists of the properties do nothing when it is there. Its documents say two things about
  it, and a list that protects nothing is a surprise.
- What counts is **what changes**: the service compares what is sent with what is stored, so a tool that sends the whole entity
  with the same value is not refused. To take a value out is to change it. When it is registered, every value that is
  sent counts, and a default of the blueprint does not.
- To delete an entity that others point to and take it out of them changes their relations: the list of **each relation** of
  each one counts, and they are locked before it is asked.
- Who is only in the list of a property can send nothing else: not the title, the owner or another property.
- The lists are of what a person declares (`spec`). The `status`, which a tool observes, needs the permission to change the entity,
  and also the list of each relation that it changes, because a relation is the same one in both.
- Everything or nothing: one that is refused refuses the write, and the answer has their names (`/spec/properties/tier`), never the values.

### D3. The decision

- **Cerbos decides, with the lists as attributes**, as for the workflows (`006` D6): `isListed`, `permittedRoles`,
  `permittedTeams`, `namedUser` and `permitsOwner`. The email of a person never leaves: only if they are named.
- `isListed` is required in the general rules (the ones of a member and of the owning team) for `create`, `update` and `delete`: a
  request that forgot it is denied. So is one whose stored permissions cannot be read: that is never "no list".
- A property is the new action `set_value`, one resource for each different list. It is also in the ceiling of the role `member`,
  and the deny of a locked entity covers it.
- **What is asked**: `update`, when something without a list changes or when nothing changes, and `set_value` for each value with a
  list that changes. There is never an empty set of questions. They go in groups of 50, and one without an answer is a "no".
- **When the blueprint has lists, it is decided after the write takes its locks**, over what is stored in that moment: what changes is
  worked out once, and nothing can happen between the decision and the write. It is the same for registering, changing, the status and
  deleting. To save permissions takes the lock of the blueprint, so it waits for the writes that are on their way. A write that
  waited for this decision and did not take it is undone.
- Without lists it is decided before, as today. If the blueprint gets its first list in between, it is decided again.
- The integrations and the workflows write as moderators of the blueprints that an administrator named for them, so the lists do not
  stop them. Who can launch a workflow is in the workflow, and the page of the permissions says it.
- An agent and a service account pass by the same rules as a person: no code looks at the type of the actor.

### D4. The reason

- `POST /v1/blueprints/{blueprint}/permissions/explain` with a person or a service account, an entity or none, and permissions that
  are not saved or none. It answers, for `register`, `update`, `unregister` and each property with a list: yes or no, and why.
- **The reason is the rule of the policy that decided.** Each rule of `catalog_entity` has an output with its name, which Cerbos
  returns with the decision (tried with the version of Tayzu). There is no second copy of the rules to keep equal.
- The reasons: administrator, moderator, the role, the team, the person, the owning team, the general rule, they created it, it is
  locked, and not in the list.
- The decision is the answer, and the output only its reason. When more than one rule has one, a deny goes first, then the
  order of the list above.
- The roles, the teams, the blueprints that somebody moderates and their internal id come from one function, the one of the sign-in.
  Somebody disabled can do nothing, and the answer says so.
- Cerbos gives no output when no rule matches, so "not in the list" is a "no" without one, for an action that has a list. In a "no",
  only a deny is read as the reason.
- It is a read: no decision is recorded as denied, and the audit says who asked, about which blueprint, and the internal id of whom.
  Its requests to Cerbos have an id that starts with `explain-`, so that the log of decisions does not mix them with the real ones.

- The input is `{ person, entity?, permissions? }`; without `permissions`, the saved ones, and with `null`, none. The answer is
  `{ isActive, actions: { register, update, unregister }, properties, relations }`, each one with `allowed` and `reason`, and the last
  two with `name`. `register` is about an entity with the same owner.
- The reasons, as data: `admin`, `moderator`, `member_role`, `team`, `person`, `owning_team`, `general`, `creator`, `locked`, `not_listed` and
  `disabled`. A "no" with `general` is the general rule that does not let them.
- A service account can have several credentials, and what one of them creates is of that credential: it created the entity when any
  of them did.

### D5. Who can

- Only an administrator sees, changes and asks for the permissions, in the policy of `catalog_blueprint`: they are part of the
  blueprint, and who edits it is an administrator. In Port a moderator can too.
- To change them needs a recent confirmation of who they are, as the other changes of who can do what (`002` D4): the route is
  marked as high risk.
- Each change is in the audit log with the names of the actions that changed, and the internal ids of the people and teams that enter
  or leave, never the emails.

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
| Audit | `catalog.audit.mutation` | Resource kind `blueprint_permissions`, with `tayzu.catalog.permissions.changed` (names of the actions), `.added` and `.removed` (internal ids) |
| Log event | `catalog.audit.permissions_explained` | Who asked and for whom, the blueprint, and `tayzu.catalog.permissions.person.id`, the internal id. Never sampled |
| Existing | `tayzu.authz.decisions` | A `set_value` counts as one more action. `explain` counts nothing here and has no `authz.check` of its own: its span has the time |

No name of a person, team or property is in a span or a metric.

## Risks

- **A list that somebody trusts and does not protect**: the tests go over every write of the service (register, upsert, status, delete
  and take out of others, batches) with one list for each action.
- **More work for each write**: one more table in a query that exists, and one resource for each different list. T3 measures it before
  the web.
- A person with the same email after being deleted, or a team that is created again, is in the lists again. The page shows who does not
  exist, to clean it. The emails of a list stay until somebody takes them out: it goes in the document of retention.
- **The order of a release**: the new policy denies every write of a member that comes without `isListed`, so an API of the version
  before cannot write with it. The policy and the API go in the same release, and the guide of operations says it.
- A blueprint that is deleted and created again has no lists. Only an administrator can, and only when it is empty.
- A member that can launch a workflow can make it write a property that has a list. The page says which workflows write there.

## Tickets

- T1: a condition that compares the person and the entity.
- T2: to know who gains and who loses with a change.
- T3: the cost of a write with 50 properties with a list, and of a sync in batches without one: under 5 % more.
- T4: a locked entity can be deleted by who created it, as today.
- T5: to name a service account in a list.

## Resolved decisions

| # | Question | Decision |
|---|---|---|
| Q1 | What is in this change | **Approved by the human in chat** (2026-12-29, Checkpoint 1): who writes, and the reason. Who sees is `062`, and "view as" is `063` (D27 of `project.md`) |
| Q2 | A list of a property against the one of the entity | **Approved** (2026-12-29): the one of the property decides (D2) |
| Q3 | Who changes the permissions | **Approved** (2026-12-29): only administrators (D5) |
| Q4 | The pull request | **Approved** (2026-12-29): to `master`, and merged when CI is green |
| Q5 | The security review of the design: 4 blocking, 6 important, 4 minor | All in the text: a locked entity (D1, D3), what changes in between (D3), the owner (D1) and each relation (D2) were the blocking ones |
| Q6 | The owner of an entity, with lists | The recommended option: the rule of `002` stays on both sides |
| Q7 | To delete a locked entity | As today, so that this change does not take a permission away without being asked (T4) |
| Q8 | Checkpoint 3: the migration `0030` | **Approved by the human in chat** (2026-12-29) |
| Q9 | Checkpoint 3: the policies `catalog_entity`, the role `member`, `blueprint_layout` and `saved_view` | **Approved by the human in chat** (2026-12-29) |
| Q10 | When to decide, with lists | After the locks, and not before with a comparison later: there is one calculation of what changes, and no moment in between |
| Q11 | Permissions that nobody can read | As a list with nobody: administrators and moderators still write, so that the syncs do not stop, and an administrator saves them again: `get` gives `isUnreadable` and the version |
| Q12 | What is left of the owner and of the `status`, with lists | As today: a `replace` without `ownerTeam` is refused, and the `status` relations that a deletion takes away need nothing |
| Q13 | Who learns what is wrong with a write, when it is decided after the locks | Only who sees the entity: `view` is asked before |
| Q14 | The measurement of T3 | Without lists: to compare a page of a sync goes from 25.0 to 25.7 ms (3 %), and one write from 5.9 to 6.4 ms (two short reads, 7 %; 5 % with the read that a sync does before it). With a list in each of 50 properties that change, 8.2 ms. It stays as it is |
| Q15 | Cerbos that accepts and never answers (review of 6.3) | A question waits 5 s at most, in every process: a write asks inside its transaction, so without a limit it would keep a connection and its locks |
| Q16 | An empty list of a relation | It is the same as no value, so sending `[]` where nothing is stored is not a change. In a property `[]` is a value |
| Q17 | Checkpoint 2 (2026-12-29) | Approved, with its PR to `master` and the merge when CI is green |
