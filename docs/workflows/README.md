# Workflows

A workflow is an action that an administrator describes once and that others launch:
it writes in the catalog, sends requests to other systems, asks people, runs other
workflows, waits for all of them, and leaves a record. A person launches it from a form. A
change in the catalog, a schedule or the end of another workflow can start it too.

| Page                                | What it is for                                           |
| ----------------------------------- | -------------------------------------------------------- |
| [Definition](definition.md)         | To write a workflow: its triggers, nodes and limits      |
| [Forms](forms.md)                   | To write the form that launches a workflow, and offer it |
| [Editor](editor.md)                 | To write it with steps, and to read the drawing of a run |
| [Approvals](approvals.md)           | To ask people, and to know who can answer                |
| [Webhooks](webhooks.md)             | To receive a request, check its signature and report     |
| [Operations](operations.md)         | To know why a run did not do what was expected           |
| [Writing a node](writing-a-node.md) | To add another type of node                              |

The code is in `packages/workflows`. The routes are in
[Attack surfaces](../security/attack-surfaces.md#catalog-routes-v1), and their document
is `openapi/workflows.openapi.json`. The decisions are in
[ADR-0039](../adr/0039-workflow-engine-in-postgresql.md),
[ADR-0040](../adr/0040-secrets-that-only-the-worker-opens.md),
[ADR-0041](../adr/0041-requests-to-addresses-of-a-tenant.md),
[ADR-0043](../adr/0043-who-can-answer-an-approval.md),
[ADR-0046](../adr/0046-a-run-is-tried-again-as-itself.md),
[ADR-0047](../adr/0047-one-definition-and-no-stored-positions.md) and
[ADR-0048](../adr/0048-forms-worked-out-in-the-server-and-in-order.md).

## Who can do what

| Who              | What                                                                                                                                                                    |
| ---------------- | ----------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| Administrator    | Writes and deletes workflows, manages the secrets, launches everything, and sees, cancels and tries again every run. Writing and deleting ask for a fresh second factor |
| Member           | Launches what the `permissions` of a trigger allow, and sees, cancels and tries again the runs that they launched                                                       |
| Everybody        | Sees in the catalog that a workflow exists: its title, description, owner team and kinds of trigger. Never its definition                                               |
| Who a step names | Answers it, except when they caused the run, see [Approvals](approvals.md)                                                                                              |
| An agent         | The same as a person with its role, except that `users` never matches a machine, and that it cannot answer an [approval](approvals.md)                                  |

## As whom it writes

A workflow writes with an identity of its own, and not with the one of who launched it.
The history of an entity says which workflow and which run changed it, and on behalf of
whom. It can write only in the blueprints that its nodes name, and never in a system
blueprint.

**So a member can create through a workflow what they could not create by hand.** That
is what self-service is for. Whoever writes the workflow decides it, with its nodes and
with who can launch it. The same is true for a workflow that another one runs. Read both before you publish it.

## What happens to the data

- The inputs, the output of each node and the state of a run are kept for 90 days after
  it ends. Administrators and who launched it can read them. What the run wrote in the
  catalog stays there.
- An answer is kept with its run: who, which button, what they wrote and when. Who can see
  the run can read it.
- A request shows only its method, its host and the status of its answer. Never its
  path, its headers or its body.
- What a job says while it works is seen by who can see the run, after Tayzu hides the
  secrets in it. See [Say what it does](webhooks.md#say-what-it-does).
- Who can see a run sees the title of every step that its start leads to, also of those that
  did not begin. See [the drawing of a run](editor.md#the-drawing-of-a-run).
- Who can see an entity sees which workflows changed it and when. The run is only for who can
  see it.
- A secret never comes out of Tayzu again, see [Secrets](webhooks.md#secrets). **Who can
  write a workflow can send a secret to another address**, so only administrators can.

## Known limits

- The nodes of one run take turns. Two webhooks that wait for a report wait at the same
  time.
- A webhook is sent at most once. If the worker stops while one is going out, nobody
  knows if it arrived, and its node ends with `interrupted`. Trying the run again can send
  it twice, and the page says so.
- Cancelling a run does not stop a job that already started in another system.
- Nobody is told by email or chat that something waits for them. The page says it.
- Times are in UTC.
- A form cannot ask for a secret or for a file. See [Forms](forms.md#what-a-form-does-not-do).
- An approval does not have the rules of a form: a definition that writes them there is refused.
