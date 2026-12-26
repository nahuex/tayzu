# integrations Specification

## Purpose
Bring what an external service has into the catalog, and keep it up to date: how an administrator connects
the service, how the organization's own mapping turns its objects into entities, what a sync may create, change
and delete, and how the organizations share the worker without holding back each other. The first service is GitHub.

## Requirements

### Requirement: An administrator connects a GitHub organization

The system MUST let an administrator connect a GitHub organization through the Tayzu GitHub App. It MUST
accept an installation only when GitHub confirms that the person who connects is an owner of its account,
and MUST NOT trust the installation id that the browser brings. An installation MUST belong to one integration at most.
The system MUST NOT store a token of the person or a secret of the organization.

#### Scenario: A first connection

- **WHEN** an administrator connects an organization and comes back from GitHub
- **THEN** the integration exists, the three default blueprints exist, and a first full sync is waiting

#### Scenario: An installation of somebody else

- **WHEN** the address that comes back has an installation id that the person cannot reach in GitHub
- **THEN** it fails with `INTEGRATION_CONNECTION_REFUSED`, no integration exists, and a security event records it

#### Scenario: A member who is not an owner

- **GIVEN** a person who can read an organization in GitHub and is not one of its owners
- **WHEN** they try to connect it to their own organization of Tayzu
- **THEN** it fails with `INTEGRATION_CONNECTION_REFUSED`, and the owner can still connect it

#### Scenario: A state that is not theirs

- **WHEN** the `state` is altered, older than 10 minutes, or of another session, person or organization
- **THEN** it fails with `INTEGRATION_CONNECTION_REFUSED` and GitHub is not called

#### Scenario: An installation already connected

- **GIVEN** an installation that another organization of Tayzu connected
- **WHEN** an administrator of this one tries to connect it
- **THEN** it fails with `INTEGRATION_CONNECTION_REFUSED`

#### Scenario: Blueprints that exist

- **GIVEN** a blueprint `githubRepository` that an administrator changed
- **WHEN** GitHub is connected
- **THEN** that blueprint stays as it was

#### Scenario: Without the App

- **GIVEN** an environment without the variables of the App
- **WHEN** an administrator opens the integrations
- **THEN** GitHub appears as not available, and everything else works

### Requirement: A mapping turns objects into entities

The system MUST accept a mapping with Port's structure: resources with a kind, a selector and the identifier,
title, blueprint, properties and relations of an entity, written in jq. It MUST refuse a mapping that is over
its limits, does not compile, or uses something this version does not support, and MUST say where.

#### Scenario: The default mapping

- **WHEN** a repository of GitHub is synced with the default mapping
- **THEN** a `githubRepository` has its name, description, language, visibility, address and default branch

#### Scenario: Objects that the selector leaves out

- **GIVEN** a selector `.archived == false`
- **WHEN** an archived repository is read
- **THEN** no entity is written for it

#### Scenario: One object, many entities

- **GIVEN** `itemsToParse` over a list of three elements
- **WHEN** the object is synced
- **THEN** three entities exist, each with the values of its element

#### Scenario: An expression that does not compile

- **WHEN** an administrator saves a mapping with a broken expression
- **THEN** it fails with `CATALOG_VALIDATION_FAILED` on the path of that expression, and the old mapping stays

#### Scenario: Something not supported

- **WHEN** a mapping has `createMissingRelatedEntities` or a relation by search
- **THEN** it is refused, naming that key

#### Scenario: A mapping that gives access

- **WHEN** a mapping writes the relation `ownerTeam`, the property `locked`, or a blueprint that starts with `_`
- **THEN** it is refused

#### Scenario: Two administrators at once

- **WHEN** two administrators save a mapping based on the same version
- **THEN** the second fails with `CATALOG_VERSION_CONFLICT`

### Requirement: Expressions of a tenant are contained

The system MUST evaluate jq apart from the thread that serves requests, with a limit of time and of output, and
without reach to the environment, files, the network or other input. A mapping MUST NOT affect the sync of
another organization beyond the time that it takes.

#### Scenario: An expression that does not end

- **WHEN** an expression runs longer than its limit
- **THEN** its resource fails, the run ends with problems, and the next run of another organization completes

#### Scenario: A result that is too large

- **WHEN** an expression gives more than the output limit
- **THEN** that object is a problem of the run and nothing is written for it

#### Scenario: Reading outside the input

- **WHEN** a mapping uses `env`, `$ENV`, `input`, `import` or another function that is not allowed
- **THEN** it is refused when it is saved

#### Scenario: An expression that uses all the memory

- **WHEN** an expression makes the evaluator run out of memory
- **THEN** its resource fails, and the next resource and the next run work

#### Scenario: A run that ends the worker

- **GIVEN** a run whose worker died twice
- **WHEN** another worker finds it
- **THEN** the run is failed and is not tried again

### Requirement: A full sync makes the catalog match the source

The system MUST sync every integration each hour and when an administrator asks. It MUST create and update what
the source has, and MUST delete only entities that the same integration created and the source no longer has. It
MUST NOT delete anything when it could not read everything.

#### Scenario: A repository that was deleted

- **GIVEN** a repository that this integration created in the catalog
- **WHEN** it no longer exists in GitHub and a full sync ends well
- **THEN** its entity is deleted

#### Scenario: An entity that a person created

- **GIVEN** an entity that a person created and the integration updated
- **WHEN** it is no longer in GitHub
- **THEN** the entity stays

#### Scenario: A person created it again

- **GIVEN** an entity that the integration created, that a person deleted and created again with the same identifier
- **WHEN** it is no longer in GitHub
- **THEN** the entity stays

#### Scenario: An object that the mapping cannot read any more

- **GIVEN** an entity that the integration created
- **WHEN** the object is still in GitHub and one of its expressions fails
- **THEN** the entity stays as it was, and it is a problem of the run

#### Scenario: A locked entity that is no longer in the source

- **GIVEN** a locked entity that this integration created
- **WHEN** it is no longer in GitHub
- **THEN** it stays, and it is a problem of the run

#### Scenario: A blueprint that leaves the mapping

- **GIVEN** entities that the integration created in a blueprint
- **WHEN** an administrator takes that blueprint out of the mapping and a sync runs
- **THEN** those entities stay

#### Scenario: A page that moves

- **GIVEN** a pull request that is open, and another one that closes while the list is read
- **WHEN** the first read does not see the open one
- **THEN** its entity stays

#### Scenario: A read that fails

- **WHEN** GitHub fails while the pull requests are read
- **THEN** nothing is deleted, of any kind, and the run says why

#### Scenario: Too many deletions

- **WHEN** a sync would delete more than half of what the integration created, and more than 5 entities
- **THEN** it deletes nothing, says how many, and an administrator can ask for a sync that accepts it

#### Scenario: Accepting the deletions

- **GIVEN** an administrator without a fresh second factor
- **WHEN** they ask for a sync that accepts the deletions
- **THEN** it is refused until they verify again, and once it is accepted a security event says who did it
- **AND** a sync that does not accept them asks for no verification

#### Scenario: What people add stays

- **GIVEN** a repository's entity with an owner team, an icon and a property that the mapping does not write
- **WHEN** it is synced
- **THEN** the three stay, and the mapped properties have the values of GitHub

#### Scenario: A target that arrives later

- **GIVEN** a pull request that is read before its repository
- **WHEN** the sync ends
- **THEN** both exist and are related

#### Scenario: Nothing changed

- **WHEN** a second sync finds the same objects
- **THEN** no entity has a new version and no event is recorded

#### Scenario: Two at once

- **GIVEN** a full sync that is running
- **WHEN** an administrator asks for another
- **THEN** the answer is the one that is running

### Requirement: Live events arrive within seconds

The system MUST receive GitHub's webhooks, accept only those with a valid signature, and update the entity from
what GitHub says at that moment. A repeated, late or disordered event MUST NOT leave an old value.

#### Scenario: A new pull request

- **WHEN** GitHub sends the event of a new pull request
- **THEN** its entity exists without waiting for the next full sync

#### Scenario: A signature that is not valid

- **WHEN** a request to the webhook has no signature or a wrong one
- **THEN** it is answered `401`, its body is not parsed and nothing is stored

#### Scenario: The same delivery twice

- **WHEN** GitHub sends the same delivery again
- **THEN** it is answered `202` and is processed once

#### Scenario: Events out of order

- **WHEN** the event of an open pull request arrives after the one that closed it
- **THEN** the entity says closed

#### Scenario: The App is removed in GitHub

- **WHEN** GitHub sends that the installation was deleted
- **THEN** the integration needs attention, its syncs stop and its entities stay

### Requirement: An integration writes as everyone else

The system MUST write through the catalog's own operations, with the integration as the actor, under the same
validation and policies. An integration MUST reach only the blueprints of its mapping in its own organization.

#### Scenario: A blueprint outside its mapping

- **WHEN** the principal of an integration creates or updates an entity of a blueprint that its mapping does not name,
  also one without an owner team
- **THEN** it is refused

#### Scenario: Who changed it

- **WHEN** a sync creates an entity
- **THEN** its history has the integration as the author

#### Scenario: A locked entity

- **GIVEN** a locked entity
- **WHEN** a sync brings other values
- **THEN** it stays as it was, and it is a problem of the run

#### Scenario: Two organizations with the same names

- **GIVEN** two organizations of Tayzu, each with its own GitHub
- **WHEN** both sync a repository with the same name
- **THEN** each has its own, and neither run can read or change the other

#### Scenario: An organization that is being deleted

- **GIVEN** an organization with a pending deletion
- **WHEN** a run or an event of it is taken
- **THEN** nothing is read from GitHub and nothing is written

### Requirement: An administrator sees and ends an integration

The system MUST show the state of an integration and its runs of the last 30 days, with counts for each kind and
the problems of each run. Disconnecting MUST stop its syncs at once and MUST keep its entities.

#### Scenario: A run with problems

- **GIVEN** a sync where two objects failed
- **WHEN** an administrator opens it
- **THEN** it shows the kind, the object and the field of each, with a reason

#### Scenario: Disconnecting

- **WHEN** an administrator disconnects an integration that is syncing
- **THEN** the run stops before its next page, the integration and its runs are gone, and the entities stay

#### Scenario: The limits of GitHub

- **WHEN** a sync reaches the reserve of the installation's rate limit
- **THEN** it goes back to the queue, starts again when GitHub allows it, and does not fail

#### Scenario: One organization does not hold back the others

- **GIVEN** an organization whose installation is at its limit, or whose sync is very long
- **WHEN** another organization has a sync or an event that waits
- **THEN** the other one is served without waiting for that limit, and the long sync ends after 30 minutes and deletes nothing
  more

### Requirement: A sync does work for what changed

The system MUST find the entities that did not change by the page, and not with a request for each one. How the objects
are grouped MUST NOT change what a sync writes, deletes or reports.

#### Scenario: Nothing changed, at a bounded cost

- **GIVEN** a sync of 200 repositories that ended well
- **WHEN** another one runs and nothing changed in GitHub or in the catalog
- **THEN** it reports all of them as unchanged, and its transactions and its questions to Cerbos depend on the number of
  pages and not on the number of repositories

#### Scenario: A person changed an entity

- **GIVEN** an entity that a person changed in the catalog after the last sync, in a property that the mapping writes
- **WHEN** the next sync runs, with no change in GitHub
- **THEN** the entity has the value of GitHub again

#### Scenario: A bad object in a group

- **WHEN** an expression fails for one object of a page
- **THEN** only that object is a problem of the run, and the others of the page are written

#### Scenario: The same entity twice in a page

- **GIVEN** an entity of the catalog with the values of the second of two objects that give it
- **WHEN** a sync reads both in one page
- **THEN** the entity has the values of the second one at the end

#### Scenario: Nothing passes from one evaluation to another

- **WHEN** a mapping is evaluated after another one, in the same thread
- **THEN** its result is the one of a new process

#### Scenario: A run that stops in the middle of a page

- **WHEN** the worker is told to stop while entities of a page are being written
- **THEN** the writes under way end, no other one starts, and the next run completes the rest
