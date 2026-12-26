# Design: 053-teams-and-membership

## Context

- `readUserEntityGrants` (`packages/auth/src/context-resolver.ts`) reads the relation `teams` of the
  caller's `_user` entity on every request of a session, so a change needs no new sign-in. A machine
  credential never has teams.
- `USER_BLUEPRINT` declares no `teams`, and `_team` has no properties
  (`packages/catalog/src/service/system-blueprints.ts`). The bootstrap leaves an existing blueprint
  alone. `backfill-user-blueprint` updates it, but compares the schema only, not the relations.
- Entities of `_` blueprints are written by the `system` actor only (`domain/reserved.ts`), through the
  entity service, on behalf of the person who asked (`user-sync.ts`).
- The policy `team` allows everything to `admin`, and `view` and `list` to `member`.
- Without an `ownerTeam`, any member may create and update an entity (`catalog_entity.yaml`).
- `ownerTeam` is compared by the identifier of its target only, and a blueprint may point that relation at
  any other blueprint. Nobody has teams today, so nothing follows from it yet.

## Goals

- Team ownership and "My teams" work in a real organization.
- No change of access is silent, and no operation of this change widens access by accident.

## Decisions

### D1. Where teams and membership live

- `_user` gains the relation `teams`, many, to `_team`: what the API already reads. `_team` gains one
  property, `description`, a text of up to 500 characters.
- `_team` is created before `_user`, because a relation needs its target.
- `backfill-user-blueprint` also compares relations and also updates `_team`. It is the job that
  already exists, and a second run changes nothing.
- A membership whose blueprint is not updated yet fails with `CATALOG_VALIDATION_FAILED`; the runbook says to
  run the job first.

_Rejected:_ a membership table (a migration, a second source for what the policies read, and filters
could not follow it); a relation from the team to its people (a team of 1,000 is one row that every
change rewrites, and the context would need a reverse read).

### D2. The operations

| Operation | Route | Action on `team` | High risk |
| --- | --- | --- | --- |
| `teams.create` | `POST /v1/teams` | `create` | No |
| `teams.update` | `PUT /v1/teams/{team}` | `update` | No |
| `teams.delete` | `DELETE /v1/teams/{team}` | `delete` | Yes |
| `teams.addMember` | `POST /v1/teams/{team}/members` | `updateMembers` | Yes |
| `teams.removeMember` | `POST /v1/teams/{team}/members/remove` | `updateMembers` | Yes |

- **The person goes in the body**, as `{ "user": "<identifier>" }`: the identifier of a `_user` entity is an
  email, and an address ends in the access log (`005` T6). Hence the `POST` to remove.
- **No read operation.** Teams and their members are entities: the list of `_team`, and the search of
  `_user` with a rule on `teams`. Both already apply the caller's `list` plan.
- The identifier of a team does not change; its title does. `teams.update` takes the version it is based
  on, as the other updates do, and it replaces: without a description, the team has none.
- `teams.delete` answers with no body, as every deletion does. The other member operations answer `{ changed }`.
- Adding someone who is in the team, or removing someone who is not, succeeds and changes nothing.
- **The caller is authorized first, then the system writes.** Each operation is authorized on the kind
  `team` with the caller's own principal. Then it writes through the entity service as the `system`
  actor on behalf of the caller, which checks its own actions as it does today. It holds no database
  connection in between, so that waiting requests cannot block each other.
- **A field of the address is refused in the body and in the query**, in every catalog route and in one place
  of `apps/api`. oRPC merges the three, and the body wins: a `DELETE` to one team could delete another. The
  authorization used the real target, but the access log named the wrong one.
- The identifier of a team has no `/` and is not made of dots only: no address could name it, so nobody could
  change or delete it.
- The address of a team route is exported as its template, so that what a caller writes there reaches no span.
- The kind `team` joins the resource ids whose shape is checked before Cerbos sees them
  (`GUARDED_RESOURCE_ID_PATTERNS`), so that no text of the caller reaches the decision log.

### D3. Who may change a membership

- An administrator (Q3). The policy says so today, and it needs no change.
- Membership gives write access to what the team owns, so `teams.addMember`, `teams.removeMember` and `teams.delete`
  are high-risk operations: a person needs a verification from the last 5 minutes (Q4).
- A service account is refused as a member. Its principal never has teams (`043`), so a membership
  would be a promise the platform does not keep.
- A person in the state `Invited` or `Staged` can be added before their first sign-in. A `Disabled` person can
  be removed but not added.
- A disabled person and a service account are refused even if the team is already in their list, so that a
  success always means a membership that works.
- A missing team and a missing person both answer `CATALOG_NOT_FOUND`, and so does another tenant's, also
  when either is deleted in the middle of the operation.

### D4. Changing one person's teams

- The operation reads the `_user` entity, changes the list and writes it with `merge` and the version it
  read. On a version conflict it tries again, three times in total, then answers
  `CATALOG_VERSION_CONFLICT`. A change of status at the same time is therefore never lost.
- The write needs an existing row: a person who is deleted in between is `CATALOG_NOT_FOUND`, never
  created again. A deadlock with the deletion of the team (SQLSTATE `40P01`) counts as a conflict and is
  tried again.
- Limits, in `CatalogLimits.team`: 50 teams for a person, because the list goes to Cerbos with every
  request, and 500 teams for an organization. The second is checked with a count and can be passed by a
  few under concurrency, which harms nothing.

### D5. Deleting a team

- In one transaction, with the team's row locked: if any `spec` relation other than `_user.teams` names the
  team, it is refused with `CATALOG_REFERENCE_VIOLATION` (Q5). Otherwise it leaves its members' lists and is
  deleted. A relation of the observed `status` does not hold it, as for every entity.
- The refusal has the shape of the deletion of an entity: up to ten names, and a number for the ones the caller
  may not see, decided with the caller's own principal, not the system's. It covers only those other relations. A person is never in it, because their identifier is an email.
- The entity service gets one internal option for it, the blueprints whose references it may detach. It
  is not in the contract.
- The existing limit of 1,000 references detached at once applies. A larger team is emptied first. If it also
  owns something, that is what the answer says.
- If PostgreSQL ends the deletion to break a deadlock, it is tried again as in D4.
- Each entity it detaches is read with its row locked, in every deletion of the catalog. Without the lock, a person
  disabled at that moment kept a history that said `Active`, and two changes had the same version.
- The checks of the people it detaches go to Cerbos in batches of 50, which is the most it takes at once. The
  redaction of a refusal does the same: with more than 50 references it was an internal error, in every
  deletion of the catalog.

_Rejected:_ detaching what it owns, which would let every member edit it, in silence.

### D6. An owner is a team of `_team`

The security assessment found that an entity whose `ownerTeam` points at another blueprint, for example a
`squad` named `payments`, would open to the members of the team `payments`.

- **When access is decided**, in the check of one entity, of a new one and in the plan of a list: an
  `ownerTeam` that is not an entity of `_team` is an owner that nobody belongs to. Only administrators and
  moderators may then edit the entity. It is never read as "no owner", which would open it to every member.
  A stored `ownerTeam` that is many counts the same way.
- **Nobody is really nobody.** That owner reaches Cerbos and the plan as the fixed `_`, which is also a valid
  identifier. So the identifier `_` is refused for a team, and is left out of the caller's teams in every check
  and in every plan.
- **When a blueprint is written**: a relation named `ownerTeam` that is many, or whose target is not `_team`,
  fails with `CATALOG_VALIDATION_FAILED` on `/relations/ownerTeam`. A stored blueprint like that is closed as
  above, and its next update must correct it. If its entities already have an owner, the compatibility rules
  refuse the correction until what they point at is deleted. No environment has data yet, so this change adds no
  other way.
- The creator of an entity can still delete it, whoever owns it, as the policy says today.
- The filters by team compare the identifier only. They give no access, and no new blueprint can make them wrong.

### D7. The app

- **Settings, Teams**, at `/settings/teams`, in the user menu next to Appearance, for administrators. The role
  in `/v1/me` only decides what is shown; the server decides what is allowed. For anyone else the page
  is the not-found page, as Appearance is.
- The list shows title, identifier and description, with paging, and a button to create one. The
  identifier is proposed from the title and can be changed until it is created. The form refuses one with
  a `/`, which has no address in the app. A new team opens its page.
- **One team**, at `/settings/teams/{team}`: its title and description, its members (name, email, status), "Add
  person", and "Delete team". "Add person" searches by name or email with the search of `_user` and leaves out
  who is in the team already, disabled people and service accounts. The filter of the search does it, so that
  nobody is lost between pages. Removing a person asks for no confirmation, because adding them again undoes it.
- The step-up dialog of `003` covers the high-risk operations. A refused deletion shows what the
  deletion of an entity shows: the first ten entities that name the team, and how many more are hidden.
- After a change of members, a new team or a deletion, the app drops the cached lists and searches. It does so
  whoever the person is, because it would have to compare emails to know that it is the caller.
- Both languages, both themes, keyboard and phone width, as every page.
- Members of the organization see teams where they do today: in the catalog, with their people in the
  Related tab.

### D8. What an attacker could try

| Threat | Answer |
| --- | --- |
| A member adds themselves to a team | Cerbos `team` denies every action except `view` and `list` |
| Writing `_user.teams` or `_team` through the entity routes | Reserved blueprints refuse every actor except `system` |
| A stolen administrator session widens access | Step-up on every change of membership, and a security event |
| Deleting a team to open its entities to everyone | Refused while it owns something (D5) |
| An entity owned by something that only has the name of a team | It belongs to nobody (D6) |
| Reading emails in a refused deletion | People are never in it (D5) |
| Finding out who exists in another tenant | Same answer for missing and foreign |
| Free text in logs | Titles, descriptions, names and emails are in no signal and no error |

## Observability contract

In `packages/catalog/src/telemetry/contract.ts`.

| Signal | Name | Attributes |
| --- | --- | --- |
| Span | `catalog.team.create`, `catalog.team.update`, `catalog.team.delete`, `catalog.team.member.add`, `catalog.team.member.remove` | The existing attributes of an operation; `tayzu.catalog.team.identifier` |
| Metric | `tayzu.catalog.operation.duration` | Existing; `tayzu.catalog.operation` gains the five names |
| Log event | `catalog.security.team_membership_changed` | `tayzu.tenant.id`, `tayzu.actor.type`, `tayzu.actor.id`, `tayzu.catalog.team.identifier`, `tayzu.catalog.team.change` (`added` or `removed`), `tayzu.catalog.entity.id`: the internal id of the `_user` entity, never the email |
| Log event | `catalog.security.team_deleted` | `tayzu.tenant.id`, `tayzu.actor.type`, `tayzu.actor.id`, `tayzu.catalog.team.identifier`, `tayzu.catalog.team.members_removed` (a count) |

The actor of both events is the person who asked, not the system. They are emitted after the commit, and
an operation that changes nothing emits none. Like the other events of `catalog.security`, they are warnings
and no sampling drops them. The change-event log of the catalog also records each
write, with who asked for it.

## Risks

- **An organization that already has `ownerTeam` values** gets working ownership when people are added.
  That is the intent, and only an administrator's action starts it.
- **A person with no team** still edits only entities that no team owns, as today.
- **A disabled person who is enabled again** has the teams they had. The page of the team shows their state,
  so that an administrator can remove them. An operation that removes a person from the organization does
  not exist yet; the change that adds it must also clear their teams.
- **Rollback**: the relation and the property can stay unused. Going back needs no data change.

## Tickets

| Ticket | Why not here |
| --- | --- |
| T1: a parent team | Port has it for reports only, and does not say whether access follows it. With `020` |
| T2: a person who manages their own team, and requests to join | It needs a policy change and a flow; with `010` or `036` |
| T3: move everything a team owns to another team | It is a mass change with its own limits; useful once someone needs it |
| T4: the number of members in the list of teams | It needs a count for each row; with the aggregations of `011` |
| T5: write what a deletion detaches in batches | A team of 1,000 takes about 3.5 seconds, with its row locked. Real teams are far smaller |

## Open questions

None.

## Resolved decisions

| Id | Topic | Resolution |
| --- | --- | --- |
| Q1 | This change exists, right after `005` | D19 of `openspec/project.md`. **The human, 2026-12-23.** |
| Q2 | First Mode A, 2026-12-23: two blocking gaps | Emails in a refused deletion (D5), and an owner that is not a team (D6). Both closed in this design. |
| Q3 | OQ1, who manages the members of a team | Only administrators, as the policy says (D3). Rejected: the team's own members, or a lead in each team, which need a policy change. **The human, 2026-12-23.** |
| Q4 | OQ2, step-up | Adding and removing a member and deleting a team need a verification from the last 5 minutes (D3). **The human, 2026-12-23.** |
| Q5 | OQ3, deleting a team that owns entities | Refused, naming the entities (D5). Rejected: leaving them with no owner, or moving them to another team (T3). **The human, 2026-12-23.** |
| Q6 | Checkpoint 1 | Approved in chat. **The human, 2026-12-23.** |
| Q7 | Found while writing the tests of D6, 2026-12-23 | The fixed owner `_` could be the name of a real team, and an owner that is many was not decided. Both closed in D6. |
| Q8 | Found while reviewing the API, 2026-12-23 | A `team` in the body replaced the one of the address, as in every route since `001`. Refused in all of them (D2, `catalog-core`). |
| Q9 | Second Mode A and the telemetry audit, 2026-12-23: no blocking finding | Four small findings fixed here: the lock of a detached entity (D5), a team with a `/`, the address of a team in the spans (D2), and a comment. One was wrong: `catalog.audit.mutation` already has who asked. |
| Q10 | Checkpoint 2 | The complete pull request (nahuex/tayzu#82) approved in chat. **The human, 2026-12-23.** |
| Q11 | Found by CI on the pull request, after Checkpoint 2, 2026-12-23 | A fault of `005`: with old statistics PostgreSQL repeated every earlier step of a path for each row, and a small search passed its timeout. Each step is now a `materialized` set, read once. `any(array(…))` was rejected: it has a slow case of its own when a blueprint is larger than the statistics say. Approved with the merge of the pull request. **The human, 2026-12-23.** |
