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
