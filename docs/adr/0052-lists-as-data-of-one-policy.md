# ADR-0052: Who writes is in lists, as data of one policy

- **Status**: Accepted
- **Date**: 2026-12-29
- **Change**: [`014-governance-and-policy-simulation`](../../openspec/changes/archive/2026-12-29-014-governance-and-policy-simulation/design.md) (design D1 to D5;
  Resolved decisions Q1 to Q14)

## Context

Every organization wants its own rules: only security changes the tier of a service, only platform registers a cluster. The rules of
Tayzu are the same for everybody, in the policies of Cerbos ([ADR-0013](0013-cerbos-as-sole-authorization-engine.md)), which an
organization cannot change.

## Decision

1. **The lists are data, and the policy is one.** They are stored with the blueprint and go to Cerbos as attributes of the
   entity. Cerbos still decides everything, with the same policy for all the organizations.
2. **A list takes the place of the general rule** of its action. The list of a property counts for its value, whoever can change the entity.
3. **It is decided after the write takes its locks**, over what is stored and what changes. Without lists it is decided before, as always.
4. **What is not known is a "no".** The policy needs to be told that there is no list. Lists that cannot be read are lists with nobody.
5. **The reason of a decision comes from the policy**: each rule has an output with its name. "Check a person" asks Cerbos
   the same questions as a write, and shows that name.

## Alternatives considered

- **A policy of Cerbos for each organization**, written from the screen. Rejected: a policy is code. It would have to be compiled,
  tested and released for each change, and an error in one could open another organization.
- **To work out the lists in the service**, and ask Cerbos only for the rest. Rejected: there would be two places that decide.
- **The general rule wins over the list of a property**, as Port does. Rejected: a list that protects nothing is a surprise.
- **A second copy of the rules to explain them.** Rejected: one day it would say something else.
- **To decide always before the locks.** Rejected: somebody could change the owner or the value in between.

## Consequences

- With lists, a write holds its transaction while Cerbos answers, some milliseconds on the same host. If Cerbos does not answer, the write is undone.
- One write without lists costs 0.4 ms more, and one that changes 50 properties with a list 2.4 ms more.
- The policy and the API have to be released together.
- The lists have emails, so they are personal data of the organization. They do not go to Cerbos, which only knows if the caller is named.
- Workflows and integrations are not stopped by the lists. The page says so.
- Who **sees** what is not decided here. It is the change `062-catalog-read-permissions`.
