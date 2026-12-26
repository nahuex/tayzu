# Integrations

An integration connects the organization with an external service, and brings what
is there into the catalog. The only service today is GitHub: its repositories, its
pull requests and its teams.

| Page                                                  | What it is for                                   |
| ----------------------------------------------------- | ------------------------------------------------ |
| [Mapping](mapping.md)                                 | To change what a sync writes                     |
| [Register the GitHub App](register-the-github-app.md) | To make GitHub available in an environment       |
| [Operations](operations.md)                           | To know why a sync did not do what was expected  |
| [Writing an adapter](writing-an-adapter.md)           | To add another service                           |
| [Performance](performance.md)                         | To know how long a sync takes, and to measure it |

The code is in `packages/integrations`. The routes are in
[Attack surfaces](../security/attack-surfaces.md#catalog-routes-v1), and their
document is `openapi/integrations.openapi.json`.

## How to connect GitHub

Only an administrator of the organization can see the integrations or change them.
The person must also be an owner of the organization in GitHub, or the owner of
the personal account ([ADR-0036](../adr/0036-one-github-app-and-proof-of-ownership.md)).

1. Open "Settings", then "Integrations", and choose "Connect GitHub". Tayzu asks
   for a fresh second factor.
2. In GitHub, choose the account and the repositories, and install the App.
3. GitHub sends you back. Tayzu checks that you own the account, creates the
   blueprints that do not exist yet, and starts the first sync.

**Every member of the organization in Tayzu sees what a sync brings.** The names,
descriptions and pull requests of private repositories are there too. Before you
connect, choose in GitHub only the repositories that everybody may know about, or
leave the others out with the `selector` of the [mapping](mapping.md).

If you are not an owner, GitHub can send a request to one. When they approve it,
connect GitHub again in Tayzu.

The new blueprints are `githubRepository`, `githubPullRequest` and `githubTeam`. A
blueprint that is already there with one of these names is not changed.

"Disconnect" stops the syncs and deletes their history. The entities stay in the
catalog. The App stays in GitHub until somebody removes it there.

## How it works

Two things bring data:

- **A full sync** reads everything that the mapping names. It runs when GitHub is
  connected, when the mapping changes, when an administrator asks for it, and
  between 60 and 70 minutes after the last one.
- **A live event** tells that one thing changed in GitHub. Tayzu keeps only its type
  and its ids, and reads that object again. It takes seconds.

Each object goes through the [mapping](mapping.md), which says which entity it
becomes. At the end of a full sync, the entities that the integration created and
that are no longer in GitHub are deleted. The rules, and why they are careful, are
in [ADR-0037](../adr/0037-what-a-sync-owns-and-may-delete.md).

The API stores the work in PostgreSQL. Another process, the integrations worker,
does it ([ADR-0038](../adr/0038-integration-queue-in-postgresql.md)).

### Who writes

A sync writes with its own identity, an actor of the type `integration`. It goes
through the same operations, checks and history as a person. In Cerbos it has the
role `integration` and moderates the blueprints of its mapping, and only those. It
is in no team. Its entities have no owner until a person gives them one, and a sync
does not change that owner. It cannot write a locked entity.

## Limits

| What                            | Limit                                                                                             |
| ------------------------------- | ------------------------------------------------------------------------------------------------- |
| Integrations of an organization | 10                                                                                                |
| Syncs asked for by a person     | 1 a minute for each integration                                                                   |
| Full syncs at once              | 1 for each integration, and 1 for each worker                                                     |
| Pull requests                   | The open ones, and those closed in the last 30 days. 500 for each repository, the open ones first |
| Problems kept of a sync         | The first 100                                                                                     |
| History of the syncs            | 30 days                                                                                           |
| Use of GitHub                   | Up to 90% of its limit of requests, then the sync starts again when GitHub allows it              |

The limits of a mapping are in [Mapping](mapping.md#limits).

## Known limits

- **A very large account does not fit in one sync.** A sync ends after 30
  minutes, and it has to fit in the requests that GitHub allows in an hour: about
  4,000 repositories with the default mapping. A larger one brings what it
  reached and deletes nothing. The limits keep one organization from holding back
  the others, which can still wait up to 30 minutes for each organization with a
  very long sync.
- **The members of a team change with the next full sync.** The App does not receive
  the events of the members.
- **A personal account has no teams.**
- **The edge can refuse an event.** It allows 1,000 requests a minute for each
  address, and GitHub sends the events of every customer from a few. Its firewall
  also reads the body, and a pull request with code in its text can look like an
  attack. GitHub does not send a refused event again by itself. The next full sync
  brings the change.
- **A second connection of the same account does not own the old entities.** It
  updates them and never deletes them.
- **A closed pull request leaves the catalog** after 30 days, or before when the
  repository has more than 500.
- **There is one worker.** While it does a very large sync, the other syncs wait.
  The events do not.
