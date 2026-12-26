# ADR-0040: The API locks the secrets of an organization, and only the worker opens them

- **Status**: Accepted
- **Date**: 2026-12-26
- **Change**: [`006-workflow-engine-core`](../../openspec/changes/archive/2026-12-26-006-workflow-engine-core/design.md) (design D10 and D11; Resolved decisions Q5 and Q6)

## Context

A workflow needs the credentials of the systems that it calls. Until now Tayzu kept no
secret of a customer. These are written by administrators, are different in each
organization, and are used with no person present.

The API is what the internet reaches. The worker has no way in.

## Decision

1. **Each secret is encrypted in the database** with AES-256-GCM and a key of its own. That
   key is encrypted with RSA-OAEP-256 and the public key of the environment.
2. **The API has the public key and the worker the private one.** Whoever takes the API can
   replace a secret and cannot read one.
3. **The tenant, the name and the use are authenticated with the data.** A row that is copied
   to another place does not open.
4. **A value never comes back.** The list has the name, who and when.
5. **It joins the request after the expressions end**, so jq never has it. What comes back
   with it is stored as `***`.
6. **The worker accepts two private keys**, and locks again with the new one what it opens
   with the old one.
7. **A report has a token for one step**, signed with a key that is used for nothing else. The
   route that receives it takes the organization from the token and never from the body.

## Alternatives considered

- **Each secret in Key Vault.** Rejected: the API would need to write in the vault that has
  the keys of the platform, with thousands of names, and the purge of an organization would
  leave the database.
- **One symmetric key in both processes.** Rejected: then the API can open them.
- **A credential of a machine to report.** Rejected: each receiver would hold a credential
  that reaches the API, for a job that only has to say that it ended.

## Consequences

- **Losing the private key loses the secrets.** The organizations would have to write them
  again. Key Vault keeps the deleted versions, and its purge protection is on.
- A copy of the database is not enough to read a secret. The private key and a copy are.
- The API cannot hide a secret in a report, because it cannot open it. It stores the report
  apart, no operation returns it, and the worker hides them.
- A receiver that changes a secret in a way that Tayzu does not look for can show it.
- An administrator can send a secret to another address, by writing a workflow. It asks for
  a fresh second factor and leaves a security event.
- The rotation of both keys is in [Secrets](../security/secrets.md#keys-of-the-workflows).
