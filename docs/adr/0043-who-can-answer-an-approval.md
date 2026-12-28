# ADR-0043: An approval is of the people that a step names, and never of who caused it

- **Status**: Accepted
- **Date**: 2026-12-28
- **Change**: [`055-workflow-approvals-and-composition`](../../openspec/changes/archive/2026-12-28-055-workflow-approvals-and-composition/design.md)
  (design D1, D2, D5; tickets T1 to T3)

## Context

A step of a workflow can ask people before it goes on. The question is who may answer, and
what a workflow can prove afterwards. Port has the same step. It says who can answer, and
nothing about somebody who approves what they asked for.

A run does not always start with a person. A change in the catalog, another workflow or an
agent can start it, and a person can be behind any of them.

## Decision

1. **Only the people that the step names**, by role, by team or by email. An administrator
   is not enough by being one.
2. **Who caused the run cannot answer it**, also as an administrator. A run stores its cause:
   who launched it or who made the change that started it, and also for whom, when it says
   it. A run that another one called, or that follows it, keeps the same cause. The
   step can allow it with `allowLauncher`.
3. **Only a person answers.** Cerbos refuses every other type of actor. Nothing says who
   operates an agent, so one could approve for its owner.
4. **One answer for each person, and it does not change.** The key of the table is the
   person, so two sessions are one.
5. **What was asked is stored when the wait starts**: the text, the form and who can answer. A
   later version of the workflow does not change it.
6. **Cerbos decides, with facts and no personal data**: whether they are named, whether they
   caused it, and the type of actor. An email never goes there.
7. **A refusal looks as if the request did not exist.**
8. **A policy over data only takes away.** It never lets in somebody that the lists do not.

## Alternatives considered

- **Every administrator can always answer.** Rejected: an approval that anybody with the
  role can give is not the one that was asked for. An administrator can still change the
  workflow, and that is in the log.
- **To let an agent answer when the step names it.** Rejected for now. It can be an option of
  a step when somebody needs it.
- **To send an email with a link that approves.** Rejected: a link is a key that can be
  forwarded. A later change tells people that something waits (T1), and they answer here.
- **To let who started it answer by default, as Port seems to.** Rejected: separating both is
  the reason to have an approval.

## Consequences

- An organization with one administrator needs `allowLauncher`, or a second person.
- **What an agent or an integration does has no known person behind.** The token of an agent
  does not say who holds it, so somebody can launch with one and approve it. The step and
  the run say that nobody knows who asked for it. Do not count on rule 2 there. Ticket T3
  is to know who holds the credential.
- Somebody with two accounts can approve what they asked for. The answers and the security
  log say which account it was.
- The security log has two random ids and the actor, so it says who answered what after the
  run is deleted at 90 days.
