# ADR-0051: An exception gives more time, and never a level

- **Status**: Accepted
- **Date**: 2026-12-29
- **Change**: [`057-scorecard-deadlines`](../../openspec/changes/archive/2026-12-29-057-scorecard-deadlines/design.md) (design D1, D2, D4 and D5;
  Resolved decisions Q1 to Q7)

## Context

A rule of a scorecard can say how many days there are to repair it. Sometimes a team cannot: it waits for a
provider, or the service is going away. Without an exception they write it in a chat, or somebody takes the rule out for
everybody.

## Decision

1. **An exception is more time for one rule of one entity.** The date of the rule becomes the later of its own and the
   end of the exception. The rule is still not passed, and the level, the filters and the numbers do not change.
2. **It always has an end**, up to 365 days from when somebody asks for it.
3. **Two people**: who can edit the entity asks, and an administrator or a moderator of the blueprint decides. Never who
   asked, nor the person for whom an agent asked. An agent or an integration never decides.
4. **What is approved is what was seen.** A request does not change: another reason or another end is another request.
5. **The date counts from when the entity stopped passing the rule**, and is stored. What was broken before the deadline
   exists gets all its days from then.

## Alternatives considered

- **The rule counts as passed while the exception lasts.** Rejected: a service with no backup would be Gold because somebody
  gave a permission, and nobody who reads the level would know.
- **An exception with no end.** Rejected: it is a rule that does not exist, and nobody looks at it again.
- **One date for everybody**, as a campaign. It needs its own list of who is in it. It can come later over the same table.
- **A scorecard that leaves out who has an exception**, with its `filter`. It stays for groups of entities. For one, it hides
  the entity from the numbers and has no end.

## Consequences

- An organization with only one administrator and no moderator cannot approve what they ask for themselves.
- When an agent asks and does not say for whom, nobody knows who is behind. The page says so, and it is the limit that
  [ADR-0043](0043-who-can-answer-an-approval.md) accepts.
- The date appears some seconds after the change, or within an hour when only time breaks the rule.
- Of the requests that nobody decided, only the last one of each rule and entity stays. The rest of the history goes with the entity or with the scorecard. The audit log keeps who asked, who decided and the end.
