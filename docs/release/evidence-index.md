# Evidence index

This file is the public index of the evidence of the first release. It has one row for each gate of
the [rehearsal runbook](rehearsal-runbook.md) and the
[first release checklist](first-release-checklist.md), in the same order.

Rules:

- The evidence itself stays in the private location that the owner controls. It never goes to an
  issue, a pull request or a commit of this repository, which is public.
- `Result` is `pending`, `pass`, `fail` or `not applicable`.
- `Date` is the day the result was recorded, as year, month and day (`YYYY-MM-DD`).
- `Recorded by` is a role, never a name: `Owner`, `Operator`, `Second human` or `Agent`.
- `Reference` is an opaque number such as `EV-018`, which names the evidence in the private
  location. For `not applicable` it is the reason, in words.
- A gate is `pass` only when every earlier gate is `pass` or `not applicable`.
- This file never holds a host name, an address, a resource identifier, a link to a run or any
  output.
- A row changes only by a reviewed pull request, once the evidence is stored.

## Index

| Gate                                  | Result  | Date | Recorded by | Reference |
| ------------------------------------- | ------- | ---- | ----------- | --------- |
| `G-SECOND-HUMAN`                      | pending | -    | -           | -         |
| `G-BOOTSTRAP`                         | pending | -    | -           | -         |
| `G-STATE-STORAGE-CONTROLS`            | pending | -    | -           | -         |
| `G-EMAIL-RELAY-VENDOR`                | pending | -    | -           | -         |
| `G-DEPLOY-ENABLED`                    | pending | -    | -           | -         |
| `G-T12-PLAN-IDENTITY-READER`          | pending | -    | -           | -         |
| `G-APPLY-SANDBOX-INFRASTRUCTURE`      | pending | -    | -           | -         |
| `G-DELETE-LOCKS`                      | pending | -    | -           | -         |
| `G-STATE-DECRYPTED-INSPECTION`        | pending | -    | -           | -         |
| `G-PEER-ENCRYPTION-NO-DRIFT`          | pending | -    | -           | -         |
| `G-ENTRA-DB-ADMIN`                    | pending | -    | -           | -         |
| `G-DNS-CERTIFICATE`                   | pending | -    | -           | -         |
| `G-PRIVATE-LINK-APPROVAL`             | pending | -    | -           | -         |
| `G-PLAT-DEFENDER`                     | pending | -    | -           | -         |
| `G-TEL-ACTIVITY-LOG-EXPORT`           | pending | -    | -           | -         |
| `G-PLAT-OPERATOR-PATH-PIM`            | pending | -    | -           | -         |
| `G-T12-DRS-2-2`                       | pending | -    | -           | -         |
| `G-RWF-PLAN-DECRYPT`                  | pending | -    | -           | -         |
| `G-DB-ROLE-PASSWORDS`                 | pending | -    | -           | -         |
| `G-DB-CREATEROLE-REHEARSAL`           | pending | -    | -           | -         |
| `G-DB-ROLE-PASSWORDS-SET`             | pending | -    | -           | -         |
| `G-EMAIL-SMTP-CREDENTIAL`             | pending | -    | -           | -         |
| `G-APPLY-SANDBOX-WORKLOADS`           | pending | -    | -           | -         |
| `G-DB-FIRST-MIGRATION`                | pending | -    | -           | -         |
| `G-INGRESS-N8`                        | pending | -    | -           | -         |
| `G-RWF-YQ-V4`                         | pending | -    | -           | -         |
| `G-RWF-ARTIFACT-VERSIONS`             | pending | -    | -           | -         |
| `G-RWF-DIGEST-MATCH`                  | pending | -    | -           | -         |
| `G-RWF-RELEASE-IDENTITY-ROLES`        | pending | -    | -           | -         |
| `G-RWF-EXECUTION-STATUS-NAMES`        | pending | -    | -           | -         |
| `G-RWF-YAML-UPDATE-KEEPS-SECRETS`     | pending | -    | -           | -         |
| `G-RWF-HEALTHZ-FRONT-DOOR`            | pending | -    | -           | -         |
| `G-DB-ROLE-ROTATION`                  | pending | -    | -           | -         |
| `G-DB-MIGRATE-REFUSES-RUNTIME-URL`    | pending | -    | -           | -         |
| `G-DB-RUNTIME-ROLE-ATTRIBUTES`        | pending | -    | -           | -         |
| `G-JOB-MAINTENANCE-NO-OVERRIDE`       | pending | -    | -           | -         |
| `G-JOB-ENV-VARS-CONTAINER-NAME`       | pending | -    | -           | -         |
| `G-JOB-ENV-VARS-MERGE`                | pending | -    | -           | -         |
| `G-COLLECTOR-INGESTION`               | pending | -    | -           | -         |
| `G-COLLECTOR-OUTAGE-QUEUE`            | pending | -    | -           | -         |
| `G-EDGE-TLS-HSTS`                     | pending | -    | -           | -         |
| `G-EDGE-DNS-DDOS`                     | pending | -    | -           | -         |
| `G-EDGE-XFF-SPOOF`                    | pending | -    | -           | -         |
| `G-EDGE-HEADERS`                      | pending | -    | -           | -         |
| `G-EDGE-REPLICA-BUDGETS`              | pending | -    | -           | -         |
| `G-NEG-VAULT-PG-REGISTRY`             | pending | -    | -           | -         |
| `G-NEG-HOST-SPOOF-COLLECTOR`          | pending | -    | -           | -         |
| `G-NEG-DEFAULT-DOMAIN`                | pending | -    | -           | -         |
| `G-NEG-WAF-PAYLOAD`                   | pending | -    | -           | -         |
| `G-TEL-NO-THIRD-PARTY-ERROR-TEXT`     | pending | -    | -           | -         |
| `G-TEL-NO-CLIENT-ADDRESS-URL-QUERY`   | pending | -    | -           | -         |
| `G-TEL-RECORDS-RETENTION`             | pending | -    | -           | -         |
| `G-TEL-COLLECTOR-ABSENCE-ALERT`       | pending | -    | -           | -         |
| `G-TEL-ALERT-QUERIES-TEST-ALERT`      | pending | -    | -           | -         |
| `G-TEL-KQL-EXPORT-TIMED`              | pending | -    | -           | -         |
| `G-EMAIL-SMTP-SMOKE`                  | pending | -    | -           | -         |
| `G-EMAIL-SMTP-ROTATION`               | pending | -    | -           | -         |
| `G-EMAIL-SPF-DKIM-DMARC`              | pending | -    | -           | -         |
| `G-EMAIL-TRACKING-OFF`                | pending | -    | -           | -         |
| `G-PLAT-BOOTSTRAP-CLI-JIT`            | pending | -    | -           | -         |
| `G-DB-USER-BACKFILL-RECONCILE`        | pending | -    | -           | -         |
| `G-ID-TEST-ENVIRONMENT-RUN`           | pending | -    | -           | -         |
| `G-ID-LOGOUT-JWT-TYP`                 | pending | -    | -           | -         |
| `G-ID-SID-SUB-DECISION`               | pending | -    | -           | -         |
| `G-ID-SSO-BACKCHANNEL-SCANS`          | pending | -    | -           | -         |
| `G-ID-044-GATE-1`                     | pending | -    | -           | -         |
| `G-ID-044-GATE-3`                     | pending | -    | -           | -         |
| `G-T12-UNFILLED-ITEMS`                | pending | -    | -           | -         |
| `G-JOB-BACKFILL-SIDECAR`              | pending | -    | -           | -         |
| `G-EMAIL-DATA-LOCATION-RETENTION`     | pending | -    | -           | -         |
| `G-MOUNT-SANDBOX`                     | pending | -    | -           | -         |
| `G-EMAIL-INVITATION`                  | pending | -    | -           | -         |
| `G-LOAD-I5`                           | pending | -    | -           | -         |
| `G-DAST-ZAP-SANDBOX`                  | pending | -    | -           | -         |
| `G-ID-VISMA-PRODUCTION-CLIENT`        | pending | -    | -           | -         |
| `G-HA-ZONE-REDUNDANT-RETRY`           | pending | -    | -           | -         |
| `G-APPLY-PRODUCTION-INFRASTRUCTURE`   | pending | -    | -           | -         |
| `G-DELETE-LOCKS-PROD`                 | pending | -    | -           | -         |
| `G-STATE-DECRYPTED-INSPECTION-PROD`   | pending | -    | -           | -         |
| `G-PEER-ENCRYPTION-NO-DRIFT-PROD`     | pending | -    | -           | -         |
| `G-ENTRA-DB-ADMIN-PROD`               | pending | -    | -           | -         |
| `G-DNS-CERTIFICATE-PROD`              | pending | -    | -           | -         |
| `G-PRIVATE-LINK-APPROVAL-PROD`        | pending | -    | -           | -         |
| `G-PLAT-DEFENDER-PROD`                | pending | -    | -           | -         |
| `G-TEL-ACTIVITY-LOG-EXPORT-PROD`      | pending | -    | -           | -         |
| `G-PLAT-OPERATOR-PATH-PIM-PROD`       | pending | -    | -           | -         |
| `G-DB-ROLE-PASSWORDS-PROD`            | pending | -    | -           | -         |
| `G-DB-CREATEROLE-REHEARSAL-PROD`      | pending | -    | -           | -         |
| `G-DB-ROLE-PASSWORDS-SET-PROD`        | pending | -    | -           | -         |
| `G-EMAIL-SMTP-CREDENTIAL-PROD`        | pending | -    | -           | -         |
| `G-APPLY-PRODUCTION-WORKLOADS`        | pending | -    | -           | -         |
| `G-REL-MIGRATIONS-0016-0018`          | pending | -    | -           | -         |
| `G-INGRESS-N8-PROD`                   | pending | -    | -           | -         |
| `G-DB-RUNTIME-ROLE-ATTRIBUTES-PROD`   | pending | -    | -           | -         |
| `G-COLLECTOR-INGESTION-PROD`          | pending | -    | -           | -         |
| `G-PLAT-BOOTSTRAP-CLI-JIT-PROD`       | pending | -    | -           | -         |
| `G-DB-USER-BACKFILL-RECONCILE-PROD`   | pending | -    | -           | -         |
| `G-EMAIL-SMTP-SMOKE-PROD`             | pending | -    | -           | -         |
| `G-EMAIL-SPF-DKIM-DMARC-PROD`         | pending | -    | -           | -         |
| `G-EMAIL-TRACKING-OFF-PROD`           | pending | -    | -           | -         |
| `G-EDGE-TLS-HSTS-PROD`                | pending | -    | -           | -         |
| `G-EDGE-DNS-DDOS-PROD`                | pending | -    | -           | -         |
| `G-EDGE-XFF-SPOOF-PROD`               | pending | -    | -           | -         |
| `G-EDGE-HEADERS-PROD`                 | pending | -    | -           | -         |
| `G-NEG-VAULT-PG-REGISTRY-PROD`        | pending | -    | -           | -         |
| `G-NEG-HOST-SPOOF-COLLECTOR-PROD`     | pending | -    | -           | -         |
| `G-NEG-DEFAULT-DOMAIN-PROD`           | pending | -    | -           | -         |
| `G-NEG-WAF-PAYLOAD-PROD`              | pending | -    | -           | -         |
| `G-TEL-RECORDS-RETENTION-PROD`        | pending | -    | -           | -         |
| `G-TEL-ALERT-QUERIES-TEST-ALERT-PROD` | pending | -    | -           | -         |
| `G-PLAT-BREAK-GLASS-OFFBOARDING`      | pending | -    | -           | -         |
| `G-REL-WARNING-BEFORE-PURGE`          | pending | -    | -           | -         |
| `G-REL-PURGE-WINDOW`                  | pending | -    | -           | -         |
| `G-REL-FULL-SSA`                      | pending | -    | -           | -         |
| `G-MOUNT-PRODUCTION`                  | pending | -    | -           | -         |
