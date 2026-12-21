# Spec Delta

## ADDED Requirements

### Requirement: The identity API is scanned through its published document

The DAST API scan MUST cover every operation of the published identity OpenAPI document as well
as the catalog document, against a throwaway tenant of the local CI stack with the identity routes mounted and the
non-sending sender. Operations that take a target user MUST be scanned against a seeded target
user, never the scanning principal; only operations that cannot be targeted safely MUST be excluded,
through the committed exclusions list, each with its reason and the test that covers it instead,
and an exclusion that matches no operation MUST fail the scan. The scan MUST fail when an identity operation that is not
excluded receives no 2xx response, when a new operation of the document is neither scanned nor
excluded, or when it reports a finding above the accepted level.

#### Scenario: Both documents are scanned

- **WHEN** the DAST script runs
- **THEN** the API scan imports the identity document as well as the catalog document, and the coverage check reports every non-excluded identity operation with a 2xx response

#### Scenario: An unlisted new operation fails the scan

- **WHEN** the identity document gains an operation that is neither scanned with a 2xx response nor in the exclusions list
- **THEN** the coverage check fails and names the operation

#### Scenario: Targeted operations hit the seeded user

- **WHEN** the identity API scan runs
- **THEN** every operation with a user path parameter is sent with the seeded target user, and the scanning principal remains active and enrolled at the end of the scan

#### Scenario: Destructive operations are excluded with a reason

- **WHEN** the exclusions list is read
- **THEN** every excluded identity operation has a reason and names the test that covers it, and the scan sends no request to it

#### Scenario: The identity scan sends no mail

- **WHEN** the identity API scan runs
- **THEN** the non-sending sender discards every message
