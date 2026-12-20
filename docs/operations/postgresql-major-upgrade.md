# PostgreSQL major upgrade

How a deployed environment's Azure Database for PostgreSQL Flexible Server
moves to a new PostgreSQL major version (`046` design D14, gate B7). The
project tracks the latest major that Azure offers in GA
([ADR-0024](../adr/0024-postgresql-tracks-latest-azure-ga-major.md)), so this
runbook is planned before the change that moves CI, `compose.yaml`, the agent
sandbox and the docs to the new major lands. The order is fixed: a backup
first, a rehearsal on a restored copy, then the upgrade, with the rollback path
ready before it starts.

The server is declared in `infra/modules/database` (design D4): private access
only, a 7-day backup retention, no geo-redundant backup, and its `version`
pinned in the HCL. A major upgrade is a reviewed IaC change of that `version`
through the deployment workflow, never a portal action.

## Before you start

- The new major is GA on Azure Flexible Server in the environment's region,
  and the repository's full test run passes on it (`pnpm test --force`, ADR-0024).
  Behaviour that the new major changes is fixed in production code or recorded,
  never hidden by loosening a test.
- The release notes of every major between the current and the new one are
  read for changes to roles, `CREATEROLE`, row-level security, extensions and
  the SQL the migrations use.
- A maintenance window is agreed and announced: the server is unavailable while
  Azure upgrades it, and the API and the jobs fail closed meanwhile.
- The operator works through the operator path with a personal Entra account
  under PIM (Q47). No password, connection string or `DATABASE_URL` is printed,
  pasted into a chat or a ticket, or kept in terminal history.

## 1. Backup first

1. Confirm in the server's backup settings that automated backups are healthy
   and note the earliest and latest restore points.
2. Take an on-demand backup where the server offers one, or note the exact
   restore point (UTC). The rehearsal restores from it.
3. Record it in the change's release record. The 7-day backup retention bounds
   how long a restore point stays available, so the rehearsal and the upgrade
   fit well inside that time.

Azure also takes its own backup before a major version upgrade. It does not
replace the restore point that the upgrade records once writes stop (step 3.2),
which is the rollback target.

## 2. Rehearsal on a restored copy

Rehearse on a copy, never on the live server.

1. Restore the backup of step 1 to a new server (point-in-time restore) in the
   same environment, network and private DNS zone, with no public access. The
   copy holds the environment's tenant data, so it keeps the same controls and
   is deleted at the end of the rehearsal.
2. Upgrade the copy to the new major with Azure's major version upgrade, and
   record how long the upgrade took. That time sizes the maintenance window.
3. Against the upgraded copy, through the operator path:
   - run `pnpm db:migrate` with `MIGRATION_DATABASE_URL` pointing at the copy
     as `tayzu_migrator`, and confirm it applies nothing new and refuses to
     run as a runtime role;
   - confirm that `tayzu_migrator` still administers the runtime roles it
     created (it sets their passwords, see [Secrets](../security/secrets.md)),
     and that no runtime role became a superuser, gained `BYPASSRLS` or owns a
     `catalog_*` table;
   - start one API revision and one execution of each job against the copy in
     the sandbox, and confirm the startup checks pass and the health probe
     answers.
4. Record the result, the upgrade time and every difference found in the
   release record. A failure stops the upgrade: fix it in code or record it, and
   rehearse again.
5. Delete the copy.

## 3. The upgrade

1. Stop writes: scale the API to zero replicas through the deployment workflow
   and make sure no job execution is running.
2. Record the restore point (UTC) now, after the last write, in the release
   record. It is the rollback target.
3. Merge the reviewed change that moves the server's `version`. The plan must
   show the server updated in place; a plan that replaces the server is
   stopped, because a replacement starts from an empty server.
4. Apply it through the deployment workflow, with the environment's approval.
5. Verify as in the rehearsal: migrations, roles, the API revision and each job.
6. Restore the API's replicas and watch the alerts and the database telemetry
   for the rest of the window.

## Rollback path

PostgreSQL has no in-place downgrade on Azure. If the upgrade fails, or the
verification finds a fault that cannot be fixed forward inside the window:

1. Keep writes stopped.
2. Restore to a new server at the restore point of step 3.2, on the old
   major, in the same network and private DNS zone.
3. Repoint the workloads at it through a reviewed IaC change and new Key Vault
   versions of the connection strings (`DATABASE_URL`, `AUTH_DATABASE_URL`, the
   job URLs and `MIGRATION_DATABASE_URL`), following the
   [change procedure](../security/secrets.md#change-procedure).
4. Verify as in step 3.5, restore the replicas, and record the rollback and its
   cause. The failed server is deleted once the restored one is verified.

Writes accepted after the restore point are lost on rollback, which is why
writes stop before it is recorded.
