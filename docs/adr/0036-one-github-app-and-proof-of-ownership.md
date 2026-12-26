# ADR-0036: One GitHub App of Tayzu, connected only by an owner of the account

- **Status**: Accepted
- **Date**: 2026-12-23
- **Change**: [`004-integrations-sdk-core`](../../openspec/changes/archive/2026-12-26-004-integrations-sdk-core/design.md) (design D2; Resolved decisions Q5 and Q7)

## Context

An organization of Tayzu wants what it has in GitHub to be in its catalog. Tayzu
needs access to read it, for a long time and with no person present.

GitHub sends the browser back to Tayzu after an installation, with the id of that
installation in the address. The id is a short number and anybody can write
another one there. Whoever connects an account sees its private repositories in
their catalog, so the id alone proves nothing.

## Decision

1. **One GitHub App of Tayzu for each environment.** It asks only to read: the
   metadata of the repositories, the pull requests, and the members of the
   organization. A customer installs that App. Tayzu stores the id of the
   installation, which is not a secret, and asks GitHub for a token of one hour
   when it needs one.
2. **The person proves that they own the account.** Tayzu exchanges the `code`
   that GitHub gives for a token of that person and asks two things: which
   installations they can reach, and whether they are an active owner of the
   organization, or the same person when the account is personal. Being able to
   reach it is not enough: a contractor could take the organization of a customer
   to another tenant and lock its owner out.
3. **The token of the person is used once.** It is never stored or logged.
4. **The way back belongs to the session that started.** The `state` is signed,
   lasts 10 minutes and names the tenant, the person and the session. It is not
   stored: the `code` works once.
5. **An installation belongs to one integration of one organization.** A second
   one is refused.
6. **Every refusal looks the same.** The answer does not say if the account is
   connected to somebody else.
7. **Without the App, the rest works.** An environment with none of its variables
   says that GitHub is not available. One with only a part of them does not start.

## Alternatives considered

- **A personal access token of the customer.** Rejected: it is a secret that Tayzu
  would store, it reaches everything that person reaches, and it stops when they
  leave.
- **A GitHub App for each organization of Tayzu.** Rejected: a private key for each
  customer to store and rotate.
- **To trust the list of installations of the person.** Rejected: it also has the
  ones that they can only read.

## Consequences

- No secret of a customer exists in Tayzu. The secrets are the three of the App,
  in [Secrets](../security/secrets.md#github-app-credentials).
- A person who does not own the organization in GitHub needs an owner to connect
  it.
- One key reads the accounts of every customer of the environment. It stays in Key
  Vault, and the App can only read.
- Somebody has to register the App by hand, once for each environment:
  [Register the GitHub App](../integrations/register-the-github-app.md).
- GitHub does not document that `state` and `code` come back together after an
  installation. Tayzu refuses when one is missing, so the flow is tried with the
  real App before its first use.
