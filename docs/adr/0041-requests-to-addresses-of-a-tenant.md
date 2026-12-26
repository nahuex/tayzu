# ADR-0041: A request to an address of a tenant goes only to a public host that is written

- **Status**: Accepted
- **Date**: 2026-12-26
- **Change**: [`006-workflow-engine-core`](../../openspec/changes/archive/2026-12-26-006-workflow-engine-core/design.md) (design D9; ticket T1)

## Context

Until now the hosts that Tayzu calls were written in its code. A webhook goes where an
administrator of a customer says. From inside the network of Azure, the same request could
reach the database, the service that gives tokens to the machine, or another customer.

A template can put the data of an event in the address. Many people can write those data.

## Decision

1. **`https` and port 443 only**, with the certificate checked.
2. **The host is written in the definition.** A template can fill what comes after it. The
   host is compared again after the templates.
3. **The name is resolved once, and the connection goes to the address that was checked.** All
   the addresses of the name must be public. The private, local, shared and reserved ranges
   are refused, also inside IPv6, and `168.63.129.16`, the address of Azure's platform.
4. **No redirect is followed.** The answer is given as it is.
5. **It has limits**: 1 MiB, an answer of 256 KiB, and 10 seconds.
6. **The headers of the connection cannot be written.**
7. **It is signed** with the format of Standard Webhooks and a key of the organization.
8. **No telemetry has the address.** The worker makes no automatic span of these requests.
9. **All of it is in one file**, `packages/workflows/src/nodes/send-request.ts`, and only it
   sends.

## Alternatives considered

- **A proxy for what goes out.** Rejected for now: another service, and the check of the
  address has to be there too. It can be added without changing a workflow.
- **A list of hosts for each organization.** Rejected for now: only administrators write
  workflows, and they would write the list too. It makes sense when others can (T1).
- **To check the name and then let the library resolve it again.** Rejected: the name can
  change between both.
- **The signature of Port.** Rejected: it uses the client secret, and here that is a hash.

## Consequences

- A system without a public address cannot receive a webhook. A customer with a firewall has
  to let Tayzu in, by its signature and not only by its address.
- A name with one public address and one private is refused.
- A new node that sends to an address of a tenant uses the same file.
- There is no limit for each host yet: 2 runs at once for each organization bound it (T5).
