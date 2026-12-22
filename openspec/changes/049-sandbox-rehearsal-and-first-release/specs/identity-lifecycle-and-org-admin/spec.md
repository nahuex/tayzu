# Delta: identity-lifecycle-and-org-admin

## ADDED Requirements

### Requirement: Outbound email accepts only plain ASCII addresses

The platform MUST send email only to and from an address with a printable ASCII local part and a
domain made of valid DNS labels. An address with a control character, DEL or a non-ASCII character
MUST be refused before any connection to the relay, with an error that does not contain the address.

#### Scenario: A non-ASCII or DEL recipient is refused

- **WHEN** a message is sent to an address that contains DEL or a non-ASCII character
- **THEN** it is refused as an invalid recipient, no connection to the relay is opened, and the error does not contain the address

#### Scenario: The sender address yields a valid host name

- **WHEN** the API starts with a sender address whose domain is not made of valid DNS labels
- **THEN** startup fails and names only the variable

## MODIFIED Requirements

### Requirement: Identity routes are unreachable until mounted

No route of this capability MUST be reachable over HTTP while the mount switch
(`MOUNT_IDENTITY_ROUTES`) is off, and the switch MUST be off by default. With
it off, every such route MUST answer exactly as an unknown `/v1` path does: 401
`CATALOG_CONTEXT_REQUIRED` for an unauthenticated caller and 404 for an authenticated
one. The routes are the fourteen of this capability: the machine-credential create and
revoke operations are library functions with no route of their own, reachable only
through them, exported only on a package subpath and importable only from the identity
code. The task that
registers the routes MUST come after the hand-off group from `002`, and the switch MUST
NOT be turned on until every hand-off item, including those closed by later tasks, is
closed. The one exception is the rehearsal sandbox, which holds synthetic users only and sends
email only to allowlisted recipient domains: there the switch MAY be turned on while the only open
items are those that cannot be observed with the routes unmounted. With the
switch on, every Fastify route outside an explicit public allowlist MUST be behind
the authenticated context resolution.

#### Scenario: Routes answer like an unknown path while the switch is off

- **GIVEN** the switch is off, which is the default
- **WHEN** any identity route (including the public accept route) is called, with and without authentication
- **THEN** each answers exactly as an unknown `/v1` path does

#### Scenario: A new Fastify route cannot be public by accident

- **GIVEN** the switch is on
- **WHEN** the Fastify route table is enumerated
- **THEN** every route outside the public allowlist is behind the authenticated context resolution, and a route added outside both fails the test

#### Scenario: No route is registered outside the switch

- **WHEN** the Fastify route table and the router's procedures are enumerated
- **THEN** every identity and credential route is registered or reachable only behind the switch

#### Scenario: The sandbox mounts with only the route-bound items open

- **WHEN** the release documents are checked for the sandbox's and production's mount gates
- **THEN** the sandbox's is followed only by gates that need the routes, and production's by none
