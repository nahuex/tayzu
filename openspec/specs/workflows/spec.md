# workflows Specification

## Purpose
An organization automates tasks from its catalog. An administrator writes a workflow as a graph of steps, and it starts by
hand, when an entity changes or on a schedule. This says who may do what, how a run goes on after a failure, what leaves
Tayzu, and how secrets are kept.

## Requirements

### Requirement: An administrator defines a workflow as a graph

The system MUST store a workflow as nodes and connections, in the JSON structure of the design. It MUST reject, at its
place in the document, whatever it does not support, a cycle, a node that no trigger reaches, an expression that does
not compile, and a name that does not exist. It MUST NOT ignore anything in silence.

#### Scenario: A first workflow

- **WHEN** an administrator saves a workflow with a manual trigger, a condition and two actions
- **THEN** it exists with version 1, and an entity of `_workflow` has its title and its owner team

#### Scenario: A node that is not supported

- **WHEN** the definition has a node of type `INTEGRATION_ACTION`
- **THEN** it fails with an error at the `type` of that node that says it is not supported, and nothing is stored

#### Scenario: A cycle

- **WHEN** a connection goes back to a node that comes before
- **THEN** it fails with an error at that connection

#### Scenario: A node that nothing reaches

- **WHEN** a node has no path from a trigger
- **THEN** it fails with an error at that node

#### Scenario: A name that does not exist

- **WHEN** a node names a blueprint, a secret, a team, another workflow, its trigger, or the output of a node that is not
  before it
- **THEN** it fails with an error at that name

#### Scenario: Over a limit

- **WHEN** a definition has more nodes, connections, triggers, expressions or bytes than the limits
- **THEN** it fails with `CATALOG_LIMIT_EXCEEDED` before anything is compiled

### Requirement: Every save is a version

A save MUST create a version that never changes. It MUST name the version it is based on. A run MUST keep its version
until it ends.

#### Scenario: Two administrators at once

- **GIVEN** two administrators who opened version 3
- **WHEN** both save
- **THEN** the first makes version 4, and the second fails with `CATALOG_VERSION_CONFLICT`

#### Scenario: A change during a run

- **GIVEN** a run of version 3 that waits for a report
- **WHEN** version 4 removes the next node, and the report arrives
- **THEN** the run continues with the nodes of version 3

### Requirement: A person launches a workflow

The system MUST let whoever a manual trigger allows launch it with inputs, and MUST check them before it creates the run.
Without permissions in the trigger, only administrators MAY. For the operations of workflows, a trigger that the
caller may not launch MUST look as if it did not exist. People and agents MUST use the same operation with the same checks.

#### Scenario: A member launches it

- **GIVEN** a trigger that allows the team `payments`
- **WHEN** a member of that team launches it with valid inputs
- **THEN** a run exists, launched by them, and it executes

#### Scenario: Somebody else

- **WHEN** a member who is not in that team launches it
- **THEN** it fails with `CATALOG_NOT_FOUND`, and their list of workflows does not have it
- **AND** the catalog shows them its title, description and owner team, and nothing of its definition

#### Scenario: Without permissions

- **GIVEN** a trigger that says nothing about permissions
- **WHEN** a member launches it
- **THEN** it fails with `CATALOG_NOT_FOUND`

#### Scenario: An input that is wrong

- **WHEN** an input is missing, unknown, of another type, or names an entity that does not exist
- **THEN** it fails with `WORKFLOW_INPUT_INVALID` at that input, and there is no run

#### Scenario: Not published

- **GIVEN** a trigger with `published: false`
- **WHEN** an administrator launches it
- **THEN** it fails and there is no run

#### Scenario: An agent launches it

- **GIVEN** a person and an agent with the same roles and teams
- **WHEN** each launches the same workflow
- **THEN** both get the same answer, and each run says who launched it

#### Scenario: Too many runs waiting

- **GIVEN** 1,000 runs waiting in the organization
- **WHEN** somebody launches a workflow
- **THEN** it fails with `WORKFLOW_QUEUE_FULL`

### Requirement: A change in the catalog starts a workflow

The system MUST start one run for each published event trigger whose blueprint, kind of change and conditions match a
change in the catalog, exactly once. Changes of other blueprints and from before the trigger existed MUST NOT start one.

#### Scenario: An entity changes

- **GIVEN** a trigger for updates of `service` with the condition that `tier` changed
- **WHEN** somebody changes the `tier` of a service
- **THEN** one run starts, with the entity before and after the change

#### Scenario: The condition is not met

- **WHEN** another property of that service changes
- **THEN** no run starts

#### Scenario: A worker that dies while it reads events

- **GIVEN** ten events that match
- **WHEN** the worker dies in the middle and another continues
- **THEN** there are ten runs, one for each event

#### Scenario: Events of people

- **WHEN** a definition has an event trigger for `_user`
- **THEN** it cannot be saved

#### Scenario: A condition that fails

- **WHEN** the expression of a condition fails for an event
- **THEN** no run starts, the workflow shows the problem, and the next event is read

#### Scenario: A workflow that starts itself

- **GIVEN** a workflow that updates the entity whose updates start it
- **WHEN** somebody updates that entity
- **THEN** five runs start one after another, and the sixth is stored as failed with `chain_too_long` and executes nothing

#### Scenario: A full queue

- **GIVEN** 1,000 runs waiting in an organization
- **WHEN** more events match
- **THEN** they wait and none is lost while they are less than 24 hours old, and the ones that are skipped are counted

### Requirement: A schedule starts a workflow

The system MUST start a run at each time of a published schedule, in UTC. It MUST reject a schedule with less than 5
minutes between two times.

#### Scenario: The time comes

- **GIVEN** the schedule `0 8 * * 1-5`
- **WHEN** it is Monday at 8:00 UTC
- **THEN** one run starts, also with two workers

#### Scenario: After a stop

- **GIVEN** a schedule for each hour and a worker that was stopped for six
- **WHEN** it starts again
- **THEN** one run starts, and the next is at the next hour

#### Scenario: Too often

- **WHEN** an administrator saves the schedule `* * * * *`
- **THEN** it fails with an error at the `cron` of that node

### Requirement: The graph decides what runs

The system MUST execute a node when every connection into it is decided and at least one was followed, and only once. It
MUST follow every connection out of a node, and only one out of a condition.

#### Scenario: Two branches and a join

- **GIVEN** a node that two branches reach
- **WHEN** both branches succeed
- **THEN** it executes once, after both, and can read the output of each

#### Scenario: A branch that was not chosen

- **GIVEN** a condition with two outlets that lead to the same node
- **WHEN** one is chosen
- **THEN** the nodes of the other do not execute, and the common one does

#### Scenario: No outlet matches

- **WHEN** no outlet of a condition is true and it has no fallback
- **THEN** that path ends and the run can succeed

#### Scenario: A node fails

- **WHEN** a node without `onFailure: continue` fails
- **THEN** the run is failed, says which node, and nothing more starts

#### Scenario: A failure that does not matter

- **GIVEN** a webhook with `onFailure: continue`
- **WHEN** it fails
- **THEN** the next nodes execute and can read its error

### Requirement: A run survives the server

The system MUST save each node before the next one starts, and another worker MUST continue the run of one that died. It
MUST NOT send a webhook again on its own.

#### Scenario: A worker that dies between two nodes

- **WHEN** the worker dies after the first of three nodes
- **THEN** another one executes the second and the third, and the first does not execute again

#### Scenario: A worker that dies during a webhook

- **WHEN** the worker dies after a webhook went out and before its answer was stored
- **THEN** the node is failed with `interrupted`, and the receiver got one request

#### Scenario: A worker that dies while it writes an entity

- **WHEN** the worker dies after the entity was written and before the node was saved
- **THEN** the node executes again, and there is one entity and one change event

#### Scenario: A run that ends the worker

- **WHEN** a run ends two workers
- **THEN** it is failed with `worker_died`, and the others continue

#### Scenario: One organization with many runs

- **GIVEN** an organization with 500 runs waiting
- **WHEN** another one launches a workflow
- **THEN** its run starts at the next free place, before those 500 end

### Requirement: A workflow writes with its own identity

A workflow MUST write entities as itself, on behalf of who launched it, through the same operations, checks and policies as
everybody. It MUST reach only the blueprints that its version names.

#### Scenario: Who changed it

- **WHEN** a workflow that a member launched creates an entity
- **THEN** its history names the workflow, the run and the member

#### Scenario: What the member could not do

- **GIVEN** a member who cannot update an entity of another team, and a workflow that does it and that they may launch
- **WHEN** they launch it
- **THEN** the entity changes

#### Scenario: A locked entity

- **WHEN** a workflow writes a locked entity
- **THEN** the node fails and the entity stays as it was

#### Scenario: A reserved blueprint

- **WHEN** a definition writes entities of `_user`
- **THEN** it cannot be saved

### Requirement: A webhook goes only to the public internet

The system MUST send a webhook only by `https`, to port 443 of a host that is written in the definition and whose every
address is public, and MUST connect to an address that it checked. It MUST NOT follow a redirect.

#### Scenario: A private address

- **WHEN** the host is or resolves to an address that is private, loopback, link-local, reserved, one of those inside
  IPv6, or that of the platform of Azure
- **THEN** the node fails with `address_refused`, no connection opens, and a security event records it

#### Scenario: A name that changes its address

- **GIVEN** a host that answers a public address the first time and a private one the second
- **WHEN** the webhook is sent
- **THEN** the connection goes to the public address

#### Scenario: A host from the data

- **WHEN** a definition has an expression in the host of the address
- **THEN** it cannot be saved

#### Scenario: A host that data makes longer

- **WHEN** a definition has the address `https://api.example.com{{ .outputs.trigger.path }}`
- **THEN** it cannot be saved

#### Scenario: A redirect

- **WHEN** the receiver answers `302`
- **THEN** the node fails, and nothing is sent to the other address

#### Scenario: Too slow or too large

- **WHEN** the answer takes more than 10 seconds or has more than 256 KiB
- **THEN** the node fails, and says which of the two

#### Scenario: The signature

- **GIVEN** an organization with a signing key
- **WHEN** a webhook is sent
- **THEN** a library of _Standard Webhooks_ accepts it with that key, and refuses it with one byte changed

### Requirement: A receiver reports the end of its work

An asynchronous webhook MUST leave the run waiting until its receiver reports or its time ends. The report MUST carry
the token of that node, and the system MUST take the organization, the run and the node from the token only.

#### Scenario: It reports a success

- **WHEN** the receiver sends `SUCCESS` with an output
- **THEN** the run continues, and the next nodes can read it

#### Scenario: It never reports

- **WHEN** the time of the node ends
- **THEN** the node is failed with `timeout`, and the run follows `onTimeout`

#### Scenario: It reports twice

- **WHEN** a second report arrives, or one in the hour after the time ended
- **THEN** it answers `409` and nothing changes

#### Scenario: A token that is not good

- **WHEN** the token is altered, is of another environment, or is older than its wait and one hour more
- **THEN** it answers `401`, the database is not asked, and nothing in the answer says why

### Requirement: The secrets of an organization cannot be read back

The system MUST store the secrets of an organization encrypted, so that the API cannot open them, and MUST NOT return, log
or show a value. A node MUST get only the secrets that it names.

#### Scenario: Use a secret

- **GIVEN** the secret `DEPLOY_TOKEN`
- **WHEN** a webhook has the header `Authorization: Bearer {{ .secrets.DEPLOY_TOKEN }}`
- **THEN** the receiver gets the value, and the run does not show it

#### Scenario: The receiver sends it back

- **WHEN** the answer has the value of the secret
- **THEN** the output has `***` in its place

#### Scenario: A report sends it back

- **GIVEN** a secret that a webhook sent
- **WHEN** the receiver reports an output with its value, as it is, inside JSON, or in its URL or base64 form
- **THEN** the output has `***`, and before that no operation returns the report

#### Scenario: Inside an expression

- **WHEN** a definition has a secret inside a longer expression, a condition or an entity
- **THEN** it cannot be saved

#### Scenario: A row that was moved

- **WHEN** the encrypted value of a secret is copied to another organization or another name
- **THEN** it does not open, and the node fails

#### Scenario: Another key of the environment

- **GIVEN** a worker with the new private key and the old one
- **WHEN** it finds a secret of the old one
- **THEN** it works, and is stored with the new one

#### Scenario: Delete one that is in use

- **WHEN** an administrator deletes a secret that a published workflow names
- **THEN** it fails with `WORKFLOW_IN_USE` and says which workflow

### Requirement: Expressions of a workflow are contained

The system MUST evaluate the expressions of a workflow with the limits of ADR-0012, apart from the API and with no reach
outside their input.

#### Scenario: One that never ends

- **WHEN** an expression does not end
- **THEN** its node fails after 5 seconds, and the runs of other organizations continue

#### Scenario: An output that is too large

- **WHEN** a node gives more than 256 KiB, or a run more than 4 MiB
- **THEN** that node fails with `output_too_large`

#### Scenario: The type of a value

- **WHEN** a property is `{{ .outputs.trigger.replicas }}` and the input is the number 3
- **THEN** the entity gets the number 3, not a text

### Requirement: A step waits for people

The system MUST let a node ask people for an answer, and MUST NOT go on until enough of the ones that it names chose the same
button, or its time ends. A person MUST count once. Who caused the run MUST NOT answer, unless the definition allows it.
Only people MAY
answer. The run MUST keep who answered, with what and when. When a program caused the run and nothing says for whom, whoever is
asked MUST be told.

#### Scenario: Two approvals

- **GIVEN** a node that asks two people of the team `platform` to approve a deploy
- **WHEN** the second of them chooses _Approve_
- **THEN** the run goes on through that outlet, and the next nodes can read both answers

#### Scenario: Somebody rejects

- **WHEN** one person chooses a button whose outlet needs one answer
- **THEN** the run goes on through that outlet, and nobody else can answer

#### Scenario: Their own request

- **GIVEN** a member of `platform` who launched the run
- **WHEN** they try to answer
- **THEN** it looks as if it did not exist, also when they are an administrator

#### Scenario: Their own change

- **GIVEN** a run that started because a member of `platform` changed an entity
- **WHEN** they try to answer, in that run or in one that it called
- **THEN** it looks as if it did not exist

#### Scenario: Their own request, one workflow later

- **GIVEN** a member of `platform` who launched a run, and another workflow that starts at its end
- **WHEN** they try to answer in the second one
- **THEN** it looks as if it did not exist

#### Scenario: An agent

- **WHEN** a service account answers, with a role that the node names
- **THEN** it looks as if it did not exist

#### Scenario: Launched by an agent

- **GIVEN** a run that a service account launched, or that started because it changed an entity
- **WHEN** a person that the node names lists what waits for them
- **THEN** it says that nobody knows who asked for it

#### Scenario: Somebody that the node does not name

- **WHEN** an administrator that the node does not name lists what waits for them, or answers
- **THEN** it is not in the list, and it looks as if it did not exist

#### Scenario: Twice

- **WHEN** a person who already answered answers again
- **THEN** it fails with `WORKFLOW_INPUT_CLOSED`, and their first answer stays

#### Scenario: Two at once

- **GIVEN** two outlets that need one answer more
- **WHEN** two people complete both at the same time
- **THEN** one of them decides, and the other gets `WORKFLOW_INPUT_CLOSED`

#### Scenario: Nobody answers

- **WHEN** the time of the node ends
- **THEN** the run fails with `timeout`, or goes on through the fallback when the node says so

### Requirement: A workflow calls another

The system MUST let a node start another workflow with inputs, and wait for its result when the node says so. It MUST start it
once for each node, also after a worker dies. The called run MUST belong to who launched the first one.

#### Scenario: With its result

- **GIVEN** a workflow that calls `create-environment` and waits
- **WHEN** the called run succeeds
- **THEN** the next node can read the output that the trigger of `create-environment` declares

#### Scenario: The called one fails

- **WHEN** the called run fails, also because its worker died twice
- **THEN** the node fails, and the run ends or goes on as `onFailure` says

#### Scenario: A worker that dies while it calls

- **WHEN** the worker dies after the called run was created
- **THEN** another one goes on, and there is one called run

#### Scenario: Inputs that are wrong

- **WHEN** the inputs do not fit the trigger that is called
- **THEN** the node fails with `input_invalid`, and no run is created

#### Scenario: Two that call each other

- **WHEN** a workflow calls one that calls it back
- **THEN** the chain ends at its limit with `chain_too_long`

#### Scenario: Deleting one that is called

- **WHEN** an administrator deletes a workflow that another one names
- **THEN** it fails with `WORKFLOW_IN_USE`

### Requirement: The end of a run starts another workflow

The system MUST start a workflow when a run of the one that it names ends with one of its results, once for each
run, also when
the worker of that run died.

#### Scenario: Only the failures

- **GIVEN** a trigger for the `FAILED` runs of `deploy`
- **WHEN** one run of `deploy` succeeds and another one fails
- **THEN** one run starts, with the identifier and the result of the one that failed

#### Scenario: A worker that dies at the end

- **WHEN** the worker dies after a run ended and before the others started
- **THEN** they start later, once

#### Scenario: Two that start each other

- **WHEN** two workflows start at the end of each other
- **THEN** it stops at the limit of the chain, and an administrator can see why

### Requirement: Who launches a workflow can depend on data

The system MUST let a manual trigger add rules over the inputs, the entities that they name, the person and their teams. The
rules MUST only take away from what the lists of the trigger give. A rule whose value is missing MUST NOT match.

#### Scenario: The owner of the service

- **GIVEN** a trigger for every member, with the rule that the team of the chosen service is one of the caller's teams
- **WHEN** a member of that team launches it, and then a member of another one does
- **THEN** the first one has a run, and the second one gets `WORKFLOW_NOT_ALLOWED`

#### Scenario: A service with no team

- **WHEN** the chosen service has no team
- **THEN** a member gets `WORKFLOW_NOT_ALLOWED`, and an administrator has a run

#### Scenario: Rules with no list

- **WHEN** an administrator saves a trigger with rules and with no role, person or team
- **THEN** it fails with an error at the rules

### Requirement: A workflow starts when the result of a rule changes

A workflow SHALL be able to start when an entity stops passing a rule of a scorecard or passes it again. Each change of a
result SHALL start it once. The run SHALL have the result before and after, and the entity.

#### Scenario: A rule is broken

- **GIVEN** a published trigger for the results that go from "Passed" to "Not passed", and a service with an owner
- **WHEN** somebody removes its owner
- **THEN** one run starts, with the rule, the scorecard and the service

#### Scenario: Only time passed

- **GIVEN** a rule for a deploy in the last 30 days, and a service that was deployed 30 days ago
- **WHEN** a day goes by and nobody changes it
- **THEN** a run starts within two hours

#### Scenario: The first time

- **GIVEN** 500 services that do not pass a rule
- **WHEN** an administrator publishes the first trigger, or changes the text of the rule
- **THEN** no run starts for them

#### Scenario: Two workflows in a circle

- **GIVEN** a workflow that repairs a rule and another one that breaks it
- **WHEN** the first one starts
- **THEN** they stop at the limit of a chain, as with the changes of an entity

#### Scenario: An organization without such a trigger

- **WHEN** its entities change
- **THEN** no result is stored

#### Scenario: Who broke it cannot approve

- **GIVEN** a workflow that starts when a rule is broken and asks for an approval
- **WHEN** somebody breaks the rule, and another person edits the same entity right after
- **THEN** neither of them can answer

#### Scenario: A property is removed

- **WHEN** a rule stops passing for every entity because its property was removed from the blueprint
- **THEN** no run starts

### Requirement: A run can be cancelled

Who launched a run and an administrator SHALL be able to cancel it until it ends. One that waits SHALL end at once. One
under way SHALL end after the step that it is doing, and SHALL start no other. The runs that it called and waits for SHALL
be cancelled too.

#### Scenario: One that waits for people

- **GIVEN** a run that waits for an approval
- **WHEN** who launched it cancels it
- **THEN** it is cancelled at once, says who did it, and nobody can answer the approval

#### Scenario: During a step

- **GIVEN** a run whose request is going out
- **WHEN** an administrator cancels it
- **THEN** the answer of the request is saved, the next step does not start, and the run is cancelled

#### Scenario: A report that comes late

- **GIVEN** a cancelled run whose job goes on in another system
- **WHEN** the job reports its end
- **THEN** the answer says that it is late, and nothing changes

#### Scenario: With a run that it called

- **GIVEN** a run that waits for another one that it called, which waits for an approval
- **WHEN** the first one is cancelled
- **THEN** the second one is cancelled too

#### Scenario: The one that called it

- **GIVEN** a run that waits for another one that it called
- **WHEN** the second one is cancelled
- **THEN** the step of the first one fails with `workflow_cancelled`

#### Scenario: Who waits for a failure

- **GIVEN** a workflow that starts when another one fails, and one that starts when it is cancelled
- **WHEN** a run of that one is cancelled
- **THEN** only the second one starts

#### Scenario: Somebody else

- **GIVEN** a run that another member launched
- **WHEN** a member cancels it
- **THEN** the answer is the same as for a run that does not exist

#### Scenario: One that ended

- **GIVEN** a completed run
- **WHEN** somebody cancels it
- **THEN** it is refused as a conflict, and the run does not change

### Requirement: A run that failed goes on from where it failed

Who launched a failed run and may still launch it, and an administrator, SHALL be able to try it again. It SHALL repeat
the step that failed and those that were open, and no step that ended well. It SHALL use the inputs and the version of the
run, and only when that version is the current one.

#### Scenario: The last step fails

- **GIVEN** a run whose first two steps ended well and whose third one failed
- **WHEN** who launched it tries again
- **THEN** only the third step is repeated, with the outputs of the first two, and the page keeps both tries

#### Scenario: After an approval

- **GIVEN** a run that was approved and failed after it
- **WHEN** it is tried again
- **THEN** nobody is asked again, and the answer stays in the run

#### Scenario: An approval that was still open

- **GIVEN** a run that failed in one branch while an approval of two people in another branch had one answer
- **WHEN** who gave that answer tries the run again
- **THEN** the approval asks two people again, and they are not one of them

#### Scenario: A run of a schedule

- **GIVEN** a run of a schedule that failed before an approval
- **WHEN** an administrator tries it again
- **THEN** that administrator cannot answer the approval

#### Scenario: Who tries it again cannot approve it

- **GIVEN** a run that failed before an approval, launched by one administrator
- **WHEN** another administrator tries it again
- **THEN** neither of them can answer the approval

#### Scenario: The workflow changed

- **GIVEN** a failed run of version 2 of a workflow that has version 3
- **WHEN** somebody tries it again
- **THEN** it is refused, and the page offers to run it again with the same inputs

#### Scenario: Somebody who may not launch it any more

- **GIVEN** a failed run, and a workflow that now only a team that its launcher is not in can launch
- **WHEN** the launcher tries it again
- **THEN** it is refused

#### Scenario: A request that nobody knows if it arrived

- **GIVEN** a run whose worker stopped while a request went out
- **WHEN** it is tried again
- **THEN** the new request has the `webhook-id` of the first one, and a report with the token of either is good for it

#### Scenario: A job that said that it failed

- **GIVEN** a step whose job reported `FAILED`, or whose report was lost because a secret was changed while it waited
- **WHEN** it is tried again
- **THEN** the new request has another `webhook-id` and another token, and the old token is not good any more

#### Scenario: Two at once

- **GIVEN** a failed run
- **WHEN** two people try it again at the same time
- **THEN** it goes back to the queue once, and one of them gets a conflict

#### Scenario: Too late, or too many times

- **GIVEN** a run that failed 8 days ago, or that was tried again 10 times
- **WHEN** somebody tries it again
- **THEN** it is refused

#### Scenario: A run that another one called

- **GIVEN** a failed run that another run called
- **WHEN** somebody tries it again
- **THEN** it is refused, and trying again the one that called it calls it again

#### Scenario: A run that it called still works

- **GIVEN** a run that failed while another one that it called goes on
- **WHEN** somebody tries it again
- **THEN** it is refused until the called one ends

### Requirement: A job says what it does while it works

A receiver SHALL be able to send lines of log and links for its step until the step ends. Who can see the run SHALL see
them. A secret of the organization SHALL never be seen in them.

#### Scenario: Lines while it works

- **GIVEN** a step that waits for a job
- **WHEN** the job sends three lines and a link
- **THEN** the page of the run shows them in less than ten seconds, and the step goes on waiting

#### Scenario: A line with a secret

- **GIVEN** a request that had a secret of the organization
- **WHEN** the job sends a line with it
- **THEN** no operation gives the line before the worker hides the secret, and then it is seen without it

#### Scenario: A line with the token of the step

- **GIVEN** a job that prints its environment
- **WHEN** its lines are seen
- **THEN** none of them has the token

#### Scenario: A secret that is not the same any more

- **GIVEN** lines of a step whose secret was deleted, or changed while the step waited
- **WHEN** the worker reads them
- **THEN** they are deleted, and a line says that they could not be shown

#### Scenario: After the end

- **GIVEN** a step that ended
- **WHEN** its job sends a line
- **THEN** it is refused as a conflict

#### Scenario: Too many

- **GIVEN** a step with 2,000 lines
- **WHEN** its job sends another one
- **THEN** it is refused, and the step goes on waiting for its report

#### Scenario: A link that is not one

- **GIVEN** a step with a link that begins with `javascript:`, or with a user and a password
- **WHEN** it is filled in, or the receiver sends it
- **THEN** it is not shown, and a line says that a link was not valid

### Requirement: Runs are found by what they are

The list of runs SHALL be filtered by state, by how they started, by date, and by who launched them. A member SHALL only
find their own.

#### Scenario: The failures of this week

- **GIVEN** runs of two weeks, completed and failed
- **WHEN** an administrator asks for the failed ones of the last seven days
- **THEN** only those are listed, the newest first, page after page

#### Scenario: A member

- **GIVEN** failed runs of several people
- **WHEN** a member asks for the failed ones
- **THEN** only their own are listed

### Requirement: An entity says which runs changed it

Who can see an entity SHALL see which workflows changed it and when. Only who can see a run SHALL get to it.

#### Scenario: A member looks at a service

- **GIVEN** a service that a run of an administrator changed
- **WHEN** a member who can see the service opens its runs
- **THEN** they see the workflow and when, and the answer does not have the id of the run

#### Scenario: An entity that they cannot see

- **GIVEN** an entity that a member cannot see
- **WHEN** they ask for its runs
- **THEN** the answer is the same as for an entity that does not exist

### Requirement: The graph of a run

A run SHALL give the steps of the version of its workflow that it uses, with their title and type, and how they are
connected, to who can see the run. It SHALL give only the steps that its trigger leads to, and SHALL NOT give their
configuration.

#### Scenario: The workflow changed after

- **GIVEN** a run of version 2 of a workflow that now has version 3
- **WHEN** its launcher opens it
- **THEN** the graph is the one of version 2

#### Scenario: A member who launched it

- **GIVEN** a workflow with a webhook that uses a secret, and a member who launched it
- **WHEN** the member reads the run
- **THEN** the graph has the title of the webhook, and neither its address nor the name of the secret

#### Scenario: Somebody who may not see the run

- **WHEN** they ask for the run
- **THEN** the answer is the same as for one that does not exist

#### Scenario: A workflow with another way to start

- **GIVEN** a workflow with a form for members and another one only for administrators, each with its own steps
- **WHEN** a member reads the run that they started with the first one
- **THEN** the graph has neither the second form nor the steps that only it leads to

### Requirement: A form answers to what is written

A field of a form MAY be hidden, disabled, read-only or filled in by an expression over the fields before it, and a form
MAY have rules over several fields. The system MUST evaluate them again at the launch, and MUST NOT start a run with a
form that is not good or that could not be evaluated.

#### Scenario: A field that does not apply

- **GIVEN** a form where "Reason" is only visible when "Environment" is production
- **WHEN** somebody launches it for staging and sends a reason
- **THEN** the launch is refused at "Reason", and there is no run

#### Scenario: Two values that do not fit

- **GIVEN** a rule that says that the maximum is not less than the minimum
- **WHEN** somebody launches it with a maximum of 1 and a minimum of 3
- **THEN** they get the message of the rule, and there is no run

#### Scenario: An expression that fails

- **WHEN** an expression of the form gives an error or does not end
- **THEN** there is no run, and the answer says at which field and never which expression

#### Scenario: A slow form of another organization

- **WHEN** the form of an organization uses all of its time
- **THEN** the forms and the launches of the others do not wait for it

#### Scenario: In a step that waits for people

- **WHEN** an administrator writes a rule in the form of an `INPUT` node
- **THEN** the save is refused at its place, and nothing is accepted that would not be applied

#### Scenario: Somebody who may not launch it

- **WHEN** they ask for the form
- **THEN** the answer is the same as for a workflow that does not exist

### Requirement: A list of entities can have a filter

A field that names an entity MAY have a filter, whose values MAY come from the fields before it. The system MUST refuse a
launch with an entity that does not pass it.

#### Scenario: The environments of a service

- **GIVEN** a form where "Environment" only takes the ones of the service that was chosen
- **WHEN** somebody launches it with an environment of another service
- **THEN** the launch is refused at "Environment"

#### Scenario: A filter with no value

- **WHEN** the value of the filter is missing or could not be worked out
- **THEN** the list is empty, and a launch with any entity is refused

### Requirement: A workflow says where it is offered

A trigger MAY say that it is offered on an entity, or when an entity of a blueprint is created. Being offered MUST NOT let
anybody launch it.

#### Scenario: On the page of an entity

- **GIVEN** a workflow that is offered on services and that only leads launch
- **WHEN** a member who is not a lead asks for the workflows of a service
- **THEN** it is not there

### Requirement: A workflow starts when a timer ends

A trigger MAY be about the end of the timers of a blueprint, or of one of them. The system MUST start the workflow once for
each end, and the cause of the run MUST be whoever set the timer.

#### Scenario: An access that ends

- **GIVEN** a workflow that deletes an access when its timer ends
- **WHEN** the date of an access comes
- **THEN** the workflow runs once, and that access is deleted

#### Scenario: Somebody sets a timer to approve their own run

- **GIVEN** a workflow that waits for an approval, and starts when a timer ends
- **WHEN** somebody sets a timer of one second, and then tries to approve the run
- **THEN** they cannot, as if they had launched it

#### Scenario: Through a rule

- **GIVEN** a workflow with an approval that starts when a rule of a scorecard breaks
- **WHEN** the rule breaks because of the end of a timer that somebody set
- **THEN** that person cannot approve the run

#### Scenario: A workflow for any change

- **GIVEN** a workflow that starts with any change of a service
- **WHEN** a timer of a service ends
- **THEN** it does not start

### Requirement: A workflow starts with the deadline of a rule

A trigger MAY be about the reminders of the rules of the scorecards, or about the end of their time. The system MUST start the
workflow once for each one, and the cause of the run MUST be whoever broke the rule.

#### Scenario: A reminder

- **GIVEN** a rule with 30 days and a reminder 7 days before, and a workflow that writes in a chat
- **WHEN** a service has 7 days left
- **THEN** the workflow runs once, with the service, the rule and the date

#### Scenario: Repaired in time

- **GIVEN** a service that passes the rule again with 8 days left
- **WHEN** the day of the reminder comes
- **THEN** nothing starts

#### Scenario: Tayzu was stopped

- **GIVEN** two reminders that passed while Tayzu was stopped
- **WHEN** it starts again
- **THEN** the workflow runs once for both
