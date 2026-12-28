# Design: 055-workflow-approvals-and-composition

## Context

- An asynchronous webhook already waits without a worker: its node is `waiting` with a deadline, and a report puts the run
  back in the queue (`006` D4, D10). What this change adds waits in the same way.
- A run ends in two places: in the transaction of its worker, and in the queue, as `tayzu_workflows`, when it killed two
  workers (`worker_died`). That role can write only the row of the run.
- A run knows how many came before it in its chain, and the sixth one is stored as failed (`006` D5).
- Cerbos decides who launches, with the lists of the trigger as attributes and `namedUser` for people (`006` D6).
- The API never evaluates an expression over data (`006` D1).
- Port has all of this, with the names used here. Its rules of `permissions.policy` have no jq.

## Goals

- An administrator puts an approval before a step, and nobody can skip it or give it to themselves by mistake.
- The same steps are written once and called from many workflows.
- An answer, the end of a called run and a run that starts at the end of another are never lost and never count twice.

## Decisions

### D1. The node that waits for people

`INPUT`, with Port's fields:

- `description`: a template, up to 4 KiB after it is evaluated.
- `userInputs`: as in a manual trigger, and `buttons`, from 1 to 5, each with `identifier`, `label` and `variant`.
- `outlets`: one for each button that decides, with `evaluationMethod: "button"`, the `identifier` of the button, and
  `numOfResponders`, from 1 to 20.
- `responders`: `roles`, `users` and `teams`, with at least one. `usersQuery` is refused (T2).
- `timeoutMinutes`, from 1 to 43,200, 10,080 by default, and `onTimeout`: `fail` (the default) or `continue`.
- `allowLauncher`, ours, `false` by default.

How it decides:

- **One answer for each person**, that does not change. An outlet wins when its button has the answers that it asks for. The
  answer that completes it and the end of the wait are one transaction, so two that arrive at once cannot both win. The
  deadline is compared after the row is locked, with the time of that moment, so an answer is never taken and then lost.
- The run follows the connections of that outlet, as in a condition. With `onTimeout: continue`, it follows the fallback.
- The output: `selectedOutlet.identifier` and `responses`, each with `buttonIdentifier`, `inputs` and `submitterInfo`.
- **Who caused the run cannot answer**, also when they are an administrator. The cause is who launched it, or who made the
  change that started it, or the cause of the run that called it or that it follows. A run keeps it, and nobody sees it: for a
  change it can be a person that `006` hides on purpose. With `onBehalfOf`, it is both. A schedule has no cause.
  `allowLauncher: true` takes the limit away, for an organization with only one administrator.
- An administrator can answer only when the node names them: here being one is not enough. An approval that anybody
  with the role can give is not the one that was asked for.
- **Only a person answers.** A rule of Cerbos refuses any other type of actor (Q5). Nothing says who operates an agent, so
  somebody could launch a run and have their own agent approve it. Launching stays the same for both.
- **What a program does has no known author.** A token of an agent does not say who holds it, and neither does an
  integration. Without a person in the cause, the list and the page of the run say that nobody knows who asked for it, and the
  guide says not to count on this rule there.

_Rejected:_ `ANY` and `ALL`. `numOfResponders` says both, and "all" of a team changes while it waits.

### D2. The answers

- `workflowInputs.list` gives what waits for the caller: the workflow, who launched it, the text, the form and the buttons.
  Never the inputs of the run or its other steps: the text has what the administrator wants to show.
- `workflowInputs.respond` takes the request, the button and the inputs, and checks them as a launch does.
- Asking about one that the caller may not answer looks as if it did not exist. One that ended is
  `WORKFLOW_INPUT_CLOSED` (`409`), and a second answer of a person too.
- The text and the responders are stored when the wait starts, so a later version of the workflow does not change them.
- Cerbos gets the lists of the node, `namedUser`, `causedByCaller`, that is always false with `allowLauncher`, and
  `responderType`, the type of the actor.
- The list is filtered in the database: the node names one of their roles, their teams or them, they did not cause it and
  did not answer, and the run did not end. It gives the 50 oldest, and Cerbos decides about those. So a flood of requests
  for others hides nothing.

### D3. Calling another workflow

- `EXECUTE_WORKFLOW`: `workflowIdentifier`, `triggerIdentifier`, `input` (templates), `wait` (`true` by default), `onFailure`
  and `timeoutMinutes` (1,440 by default, up to 43,200).
- `WORKFLOW_TRIGGER`: `published`, `userInputs` as in a manual trigger, and `output`, templates over the outputs of the called
  run. Port's `inputSchema` is a second language for the same thing, so it is refused with its place.
- **The called run has the id of the node that called it.** A worker that dies and starts the node again finds it there, so it
  is never created twice, and nothing else has to say who waits for whom.
- It has the current version, the next number of the chain, and the launcher and the cause of its caller, so who launched the
  first one can see it. It counts in the limits of D4.
- The names are written, never calculated. Saving checks that the workflow and its trigger exist, and that it is not
  itself. The node fails with `workflow_not_available` when it is not published or it is gone, `input_invalid`, `queue_full`,
  and `chain_too_long`, which also ends two that call each other.
- **An administrator decides it by writing it**, as with the blueprints (`006` D7): who launches the first one can start the
  called one without permission of their own.
- The output: `workflowRunIdentifier`, and when it waits, `status` and the `output` of the trigger. The worker calculates
  that output at the end of the called run and saves it with it. When the time ends, the called run goes on.
- A workflow that others call, or whose end others wait for, cannot be deleted: `WORKFLOW_IN_USE`, with
  `reason: used_by_workflows`.

### D4. The end of a run

`WORKFLOW_RUN_CONCLUDED_TRIGGER`, with `workflowIdentifier`, `results` (`SUCCESS`, `FAILED`) and `published`. Its output is
`workflowRun` with `identifier`, `workflowIdentifier`, `status` and `result`.

- `condition` and `CANCELLED` are refused: the first step can be a condition, and nothing cancels a run yet (`007`).
- **Each run is concluded once.** It ends as not concluded, whoever ends it. Then one transaction gives its result to the
  node that waits for it, creates the runs of these triggers, and marks it. The worker does it right after a run ends, and a
  round every 5 seconds finds what is left: the runs that ended as `worker_died`, and those of a worker that died then.
- The new runs have nobody as launcher, as with a change, and the next number of the chain. One that is stored only to say
  `chain_too_long` starts nothing, or a loop would never end.
- The conclusion also closes the nodes that the run left open, so a dead run asks nothing.
- The order of the locks is always the same: the one of the organization's workflows, the run that ended, and its caller.
- **An organization has at most 5,000 runs that wait** for people, a report or another run, beside the 1,000 of the queue.
  Without it, 5 levels of 50 calls would be millions. Whoever creates a run checks both: a launch gets
  `WORKFLOW_QUEUE_FULL`, a call fails with `queue_full`, and a trigger waits or shows it as its last problem.
- One launcher has at most 500 of those 5,000, or one person could stop the workflows of everybody for 30 days: nothing
  cancels a run yet (`007`).

### D5. Permissions over data

`permissions.policy`: `combinator` and up to 20 `rules`, each with `property`, `operator` and `value`.

- A property has a `context`: `form` (an input, or `<input>.$identifier`, `.$title`, `.$team` or a property of the entity
  of the input), `user` (`$identifier`) and `userTeams` (`$identifier`). `value` can be another one.
- The operators: `=`, `!=`, `>`, `<`, `>=`, `<=`, `in`, `notIn`, `contains`, `notContains`, `containsAny`, `empty` and
  `notEmpty`. A value that is missing or of another type does not match, also with the ones that deny.
- It is checked when it is saved: the inputs exist, and the operator is one of the type.
- **The lists give, and the policy takes away.** Somebody needs one of the lists and the policy. A policy with no list is
  refused when it is saved: only administrators could launch it, and they do not need it. Port's page does not say how the
  two combine, and this never gives more than somebody wrote.
- Cerbos is asked twice. First, with the lists, as today: a refusal looks as if it did not exist. Then, when the
  policy does not
  match, with `policyMatched: false`, that only an administrator passes: the refusal is `WORKFLOW_NOT_ALLOWED` (`403`), and
  does not say which rule. No value of an entity and no email goes to Cerbos.
- The question to Cerbos comes before the transaction that creates the run, and only for a trigger with a policy. The policy
  is decided inside, over the entities that the form names, after the inputs are checked.
- Those entities are read with no permission of the caller, for the decision only. `003` lets every member read the
  catalog. When that changes, this has to ask first.

### D6. The data

| Change | What for |
| --- | --- |
| `workflow_response` (new): node run, who, button, inputs, when. One for each node run and person | D1. `tayzu_app` reads and inserts; `tayzu_purge` reads and deletes. Row-level security, forced |
| `workflow_node_run.asks` | The text, the form, the responders and `allowLauncher`. An index of those that wait |
| `workflow_run.caused_by` | D1: a list of one or two actors, or null |
| `workflow_run.output` | D3: of a called run that succeeded |
| `workflow_run.concluded` | D4. True for those of before the migration: one that is under way then starts no other. An index of those that ended and are not |
| An index of the runs that wait, by organization | The limit of D4 |
| `workflow_trigger.source_workflow` | D4. An index, and the check of its shape |
| `trigger_type` and `type`: `workflow` and `run` | D3, D4 |

`tayzu_workflows` reads one more column, `concluded`, to know which organizations have something to conclude. It
writes nothing more. `tayzu_app` does the rest in the organization.

### D7. GitHub Actions moves to `054`

A node that starts them needs the key of the GitHub App, and the worker of the workflows does not have it on purpose
(`006` Q7). It also needs a permission to write in the repositories of customers, and it cannot be tried until the first
real installation. `054-integrations-github-depth` has all three. Until then a webhook to the API of GitHub does it, with a
token of the organization saved as a secret.

### D8. The pages

- _Workflows_ starts with **Waiting for you**, when there is something: each one with its text, its form and its
  buttons. The navigation shows how many. It asks again every 30 seconds while the page is visible.
- A run shows the step that waits, who can answer, the answers with their names and dates, and a link to the run that it
  called and to the one that called it.
- A button with the variant `danger` asks for a confirmation.

### D9. What an attacker could try

- **To approve their own change**: D1, also through a called workflow, a chain, a change in the catalog, or an agent. Somebody
  with two accounts can, and somebody whose change came through an integration. An administrator can change the workflow. The
  answers and the security log say who it was.
- **To answer twice with two sessions**: the key of the table is the person.
- **To guess a request**: its id is random, and a refusal looks as one that does not exist.
- **To hide something in the text of an approval**: it is text, never HTML or links.
- **To start thousands of runs with two workflows that start each other**: the chain has 5, and what goes over starts
  nothing.
- **To read an entity through a policy**: the answer is one yes or no, over an entity that they named and may read.

## Observability contract

| Name | Kind | Attributes |
| --- | --- | --- |
| `workflowInputs.list`, `workflowInputs.respond` | Spans of the shared pipeline | Those of an operation |
| `workflows.conclude` | Span | `tayzu.tenant.id`, `tayzu.workflow.outcome`: `concluded`, `full`, `idle` or `interrupted` |
| `tayzu.workflows.responses` | Counter, `{response}` | `tayzu.workflow.outcome`: `counted` or `decided` |
| `catalog.security.workflow_input_answered` | Log, info | Those of the other security events, `tayzu.workflow.run.id` and `tayzu.workflow.node_run.id` |

`tayzu.workflow.node_type` has two more values, and `tayzu.workflow.trigger_type` two more. A text, an answer, a button and
a rule never reach these signals. The two ids are random. With them, the log says who answered what after the run is
deleted at 90 days.

## Security assessment (SSA)

| Section | Applies | Where |
| --- | --- | --- |
| SEC03 Access control | Yes | A new kind, `workflow_input` (D1, D2), the rule of the policy (D5), and calling others (D3) |
| SEC06 Misuse | Yes | D9, the chain and the limits |
| SEC12 Tests | Yes | Each rule of D1 and D5 has a test that fails without it |
| SEC14 Permissions | Yes | `0023`: one new table with forced isolation, and one more column for the worker (D6) |
| SEC16 Logging | Yes | The contract above |
| The others | No | No new surface without a session, secret, dependency, upload, email or infrastructure |

## Risks

- **Nobody sees that something waits.** The page shows it, and T1 will tell them. The default of 7 days leaves time.
- **Two people that approve each other's changes.** `numOfResponders` can ask for more. No system avoids it.

## Migration plan

`0023` adds, and changes three checks. Its way down refuses to run while there are triggers or runs of the new types.

## Tickets

| Ticket | Why not here |
| --- | --- |
| T1: tell people what waits for them, by email and by chat | The worker sends no email. It needs preferences, or it becomes noise |
| T2: `usersQuery`, and policies over the properties of a person or a team | Nobody writes those properties yet |
| T3: who holds the credential of an agent, as part of the cause | The token does not carry it: the exchange of ADR-0016 has to give it |

## Open questions

None.

## Resolved decisions

| ID | Topic | Decision |
| --- | --- | --- |
| Q1 | Checkpoint 1 | The human asked to go on with the recommended options, with no question for each one. **The human, 2026-12-26.** |
| Q2 | GitHub Actions | To `054` (D7), the recommended option. |
| Q3 | Who caused a run cannot answer it, by default | D1, the recommended option. Port does not document it. |
| Q4 | The policy and the lists | The lists give and the policy takes away (D5), the recommended option. |
| Q5 | Programs cannot answer | D1, the recommended option of the Mode A review. An option for each node can come when somebody needs it. |
| Q6 | Checkpoint 3: the migration `0023`, and the Cerbos policies of `workflow_input`, of `execute` of a workflow and of the two roles | Approved as written, with only named people answering. **The human, 2026-12-28.** |
| Q7 | The names in an answer | D8 asks for them, and a run stores only ids. The host of the API gives the names of the members of the organization, for who answered and for who launched what waits. Somebody who left has none. |
| Q8 | The size of the answers | 200 KiB for all of a node. They are in its output, that has a limit of 256 KiB, and an answer cannot be taken and then lost. |
| Q9 | Enter in the form of an answer | It sends nothing: each button says something else, so one has to be chosen. |
| Q10 | The security review of the code | One finding was high: somebody could launch with an agent of theirs and approve it, with no warning. Now it says that nobody knows who asked for it. Also: 500 runs that wait for each launcher, a conclusion that fails does not hold back the others, emails in any case in a policy, and an owner that is not one team matches no rule. |
| Q11 | Checkpoint 2 | Approved by the human on 2026-12-28, with the risk of T3 mitigated and not closed |
