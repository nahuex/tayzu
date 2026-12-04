# Spec Delta

## ADDED Requirements

### Requirement: The identity API is scanned through its published document

The DAST API scan MUST cover every operation of the published identity OpenAPI document as well
as the catalog document, against a sandbox tenant with the identity routes mounted and the
non-sending sender. Operations that would destroy the scanned tenant or lock the scanning
principal out MUST be excluded only through the committed exclusions list, each with its reason
and the test that covers it instead. The scan MUST fail when an identity operation that is not
excluded receives no 2xx response, when a new operation of the document is neither scanned nor
excluded, or when it reports a finding above the accepted level.

#### Scenario: Both documents are scanned

- **WHEN** the DAST script runs
- **THEN** the API scan imports the identity document as well as the catalog document, and the coverage check reports every non-excluded identity operation with a 2xx response

#### Scenario: An unlisted new operation fails the scan

- **WHEN** the identity document gains an operation that is neither scanned with a 2xx response nor in the exclusions list
- **THEN** the coverage check fails and names the operation

#### Scenario: Destructive operations are excluded with a reason

- **WHEN** the exclusions list is read
- **THEN** every excluded identity operation has a reason and names the test that covers it, and the scan sends no request to it

#### Scenario: The identity scan sends no mail

- **WHEN** the identity API scan runs
- **THEN** the non-sending sender discards every message
