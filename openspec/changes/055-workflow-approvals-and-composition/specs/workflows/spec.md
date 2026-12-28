# Delta for workflows

## ADDED Requirements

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

## MODIFIED Requirements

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
