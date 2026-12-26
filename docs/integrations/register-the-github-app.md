# Register the GitHub App

Each environment has its own GitHub App. A person registers it once, by hand. Until
then, the page of the integrations says that GitHub is not available, and the
integrations worker does not exist.

`<host>` is the public host name of the environment.

## 1. Create the App

In GitHub, under an organization that Tayzu's team controls: "Settings",
"Developer settings", "GitHub Apps", "New GitHub App".

| Field                                                  | Value                                                                   |
| ------------------------------------------------------ | ----------------------------------------------------------------------- |
| Homepage URL                                           | `https://<host>`                                                        |
| Callback URL                                           | `https://<host>/settings/integrations/github/connected`                 |
| Request user authorization (OAuth) during installation | On. Without it, no `code` comes back and every connection is refused    |
| Webhook, active                                        | On                                                                      |
| Webhook URL                                            | `https://<host>/v1/integrations/github/webhook`                         |
| Content type                                           | `application/json`                                                      |
| Webhook secret                                         | A new one, see [Secrets](../security/secrets.md#github-app-credentials) |
| SSL verification                                       | On                                                                      |
| Where can this GitHub App be installed                 | Any account, or only the organization that owns the App can connect     |

Permissions. All of them only to read, and no other one:

| Kind         | Permission    | Access    |
| ------------ | ------------- | --------- |
| Repository   | Metadata      | Read-only |
| Repository   | Pull requests | Read-only |
| Organization | Members       | Read-only |

Events: `Pull request`, `Repository` and `Team`. GitHub sends the events of the
installation to every App.

Then generate a private key and a client secret, and write down the App ID, the
client ID and the last part of the public address of the App, its slug.

## 2. Give the values to the environment

| Variable                                                                          | Where it goes                                                                                                                           |
| --------------------------------------------------------------------------------- | --------------------------------------------------------------------------------------------------------------------------------------- |
| `GITHUB_APP_ID`, `GITHUB_APP_SLUG`, `GITHUB_APP_CLIENT_ID`                        | The variables `TF_VAR_GITHUB_APP_ID`, `TF_VAR_GITHUB_APP_SLUG` and `TF_VAR_GITHUB_APP_CLIENT_ID` of the GitHub environment `plan-<env>` |
| `GITHUB_APP_PRIVATE_KEY`, `GITHUB_APP_CLIENT_SECRET`, `GITHUB_APP_WEBHOOK_SECRET` | Key Vault of the environment                                                                                                            |
| `INTEGRATIONS_DATABASE_URL`                                                       | Key Vault of the environment, with the password of the role `tayzu_integrations`                                                        |

How to store each secret, and how to change it later, is in
[Secrets](../security/secrets.md#github-app-credentials) and in
[Integrations worker](../security/secrets.md#integrations-worker). The four secrets
must be there before the next step. An app that names a missing secret does not
start.

Delete the copies of the private key from the computer that downloaded it.

## 3. Turn it on

1. Set `github_app_enabled` to `true` in `infra/environments/<env>.tfvars.json`, in a
   reviewed pull request. It is off in every environment today.
2. Run the deployment. It creates the worker, gives the API its variables and
   turns on the two [alerts](operations.md#alerts).

## 4. Try it before the first use

GitHub does not document two answers that the connection needs. Try them with the
real App, in the sandbox first, before any customer uses it. Use an organization of
GitHub for tests, with one repository, one pull request and one team.

| Try                                                         | What must happen                                                                                                                        |
| ----------------------------------------------------------- | --------------------------------------------------------------------------------------------------------------------------------------- |
| Connect as an owner of the organization                     | GitHub comes back with `state`, `code` and `installation_id`. The page of the integration opens, and the first sync ends as "Completed" |
| Connect an account where the App is already installed       | The same. If GitHub shows its settings and does not come back, remove the App there and install it again from Tayzu                     |
| Connect as a member who is not an owner                     | The page says that an owner must approve the App, or that GitHub could not be connected. Nothing is connected                           |
| Connect the same account from another organization of Tayzu | "GitHub could not be connected"                                                                                                         |
| Connect a personal account                                  | It connects, and has no teams                                                                                                           |
| Open a pull request                                         | It is in the catalog in less than a minute                                                                                              |
| Suspend the App in GitHub, and activate it again            | "Suspended in GitHub", then "Active" and a new sync                                                                                     |
| Look at "Advanced", "Recent deliveries" in the App          | Every delivery has the answer `202`                                                                                                     |

If an owner is refused in the first try, do not change the check. Look at the
address that GitHub opened: one of the three values is missing, and the settings of
step 1 are the first thing to review.

## On a developer's computer

Without the variables, GitHub is not available and everything else works. The tests
use a copy of GitHub that answers from memory, and need no App.
