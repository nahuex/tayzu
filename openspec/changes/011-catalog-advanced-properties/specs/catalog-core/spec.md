# Delta: catalog-core

## ADDED Requirements

### Requirement: Properties that Tayzu works out

A blueprint MAY have mirror, calculation and aggregation properties. The system MUST work out their values, MUST refuse to
let anybody write them, and MUST give them apart from what was written.

#### Scenario: A value of a related entity

- **GIVEN** a service of the system "Payments", which is of the domain "Money", and a mirror of `system.domain.$title`
- **WHEN** somebody reads the service
- **THEN** its value is "Money", and after the domain gets another title it is the new one

#### Scenario: How many are related

- **GIVEN** a service with three incidents, two of them open, and an aggregation that counts the open ones
- **WHEN** somebody reads the service
- **THEN** its value is 2, and it is 0 for a service with no incident

#### Scenario: A value from an expression

- **GIVEN** a calculation that makes a link with the identifier of the entity
- **WHEN** somebody creates an entity
- **THEN** in some seconds the entity has its link, and until then the answer says that it is not ready

#### Scenario: An expression that fails

- **WHEN** a calculation gives an error, does not end, or gives another type
- **THEN** that value is empty and says so, the other ones are there, and no answer has the expression or the error

#### Scenario: Somebody writes one

- **WHEN** a write has a value for one of these properties
- **THEN** it is refused at its place

#### Scenario: A slow organization

- **WHEN** every calculation of an organization uses all of its time
- **THEN** the workflows of the others start as before, and their calculations go on

### Requirement: What a worked out property uses stays there

The system MUST refuse a change that takes out a property or a relation that a mirror, a calculation or an aggregation uses,
and MUST say which ones use it.

#### Scenario: A property that another blueprint shows

- **GIVEN** a mirror of `service` that shows the property `tier` of `system`
- **WHEN** an administrator takes `tier` out of `system`
- **THEN** it is refused, and the answer names the mirror of `service`

### Requirement: A worked out value shows only what its reader can see

A mirror and an aggregation MUST only use entities that the caller can list, also the ones in the middle of a path. A value
that was worked out with everything MUST only be given to who can list every entity. The same MUST be true in a filter.

#### Scenario: A mirror of an entity of another team

- **GIVEN** a viewer of the team "Web" who can list nothing, and a service of "Web" in a system of "Payments"
- **WHEN** they read the service
- **THEN** the mirror of the system has no value, and an aggregation counts 0

#### Scenario: A path through what they cannot list

- **GIVEN** a moderator of `service` who is not a member, and a mirror of `system.domain.$title`
- **WHEN** they read a service
- **THEN** the mirror has no value

#### Scenario: A calculation that uses a mirror

- **WHEN** that moderator reads it, or a mirror of it, whether it has a value, failed or is not ready
- **THEN** the answer is always that they cannot see it

#### Scenario: A filter that asks for it

- **WHEN** they look for the services whose mirror has a value of an entity that they cannot list
- **THEN** the service is not there, as if there were none

### Requirement: They can be filtered and scored

The system MUST accept these properties in a filter and in the rules of a scorecard, as any property of their type.

#### Scenario: The services with open incidents

- **WHEN** somebody looks for the services where the number of open incidents is more than 0
- **THEN** they get those services, as they are now

#### Scenario: One that takes too long

- **WHEN** working out the values of a page takes more than 3 seconds
- **THEN** the page has its entities, and those values say that they could not be worked out
