# Delta: workflows

## ADDED Requirements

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
