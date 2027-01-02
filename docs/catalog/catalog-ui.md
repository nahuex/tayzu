# Catalog UI

The web app of OpenSpec change
[`003-catalog-ui-core`](../../openspec/changes/archive/2026-11-27-003-catalog-ui-core/design.md):
a single-page React app in `apps/web` (`@tayzu/web`), built by Vite and served
by `apps/api` on the API's own origin
([ADR-0025](../adr/0025-same-origin-web-hosting.md)). It shows the catalog of
[Catalog core](catalog-core.md) through the routes and the checks of
[Authentication and authorization](auth-and-rbac.md). The server decides
everything; the UI only shows its answers. Where the code and an older
sentence of the design differ, this page describes the code. The package's
working rules are in `apps/web/CLAUDE.md`, and the per-route security view is
in [Attack surfaces](../security/attack-surfaces.md#web-ui-003).

## Pages and routes

TanStack Router's code-based tree, in `apps/web/src/app/router.tsx`. Every
search parameter goes through a Zod schema in `src/app/search-params.ts`: an
invalid value falls back to its default, never to an error page. The entity
route strips its default value from the URL. The table route does not: see
[The table: columns, layouts and views](#the-table-columns-layouts-and-views).
Its filter is not a search parameter: it goes after the `#`, see
[What the URL says](#what-the-url-says).

| Route                                     | Access                | What it shows                                                                                                                                                              | Search parameters                                                                                                                         |
| ----------------------------------------- | --------------------- | -------------------------------------------------------------------------------------------------------------------------------------------------------------------------- | ----------------------------------------------------------------------------------------------------------------------------------------- |
| `/sign-in`                                | Public                | Email and password, then a TOTP or backup code when the account has MFA; "Sign in with Visma Connect"; a link to `/forgot-password`                                        | `returnTo` (an in-app path), `error` (`sso` only)                                                                                         |
| `/forgot-password`                        | Public                | One email field and the same "if an account exists" message for every answer but a rate limit                                                                              | None                                                                                                                                      |
| `/reset-password`                         | Public                | New password and confirmation, from the `#reset=…&token=…` link of the reset email; a factor field when the account has MFA                                                | None (the values come from the fragment)                                                                                                  |
| `/accept-invitation`                      | Public                | "Create a new account" or "I already have an account" (an embedded sign-in), or "Accept" when signed in, from the `#invitation=…&token=…` link                             | None (the values come from the fragment)                                                                                                  |
| `/step-up/complete`                       | Public                | Where the Visma Connect re-authorization callback lands: it returns to the stored page, or shows a failure                                                                 | `result` (`failed` or `rate_limited`)                                                                                                     |
| `/change-password`                        | Session, gate page    | The temporary-password change form (gate `password_change_required`), or the "ask an administrator" page (gate `password_expired`)                                         | `returnTo`                                                                                                                                |
| `/mfa/enrol`                              | Session, gate page    | TOTP enrolment: password, QR code and secret, backup codes, then a code check (gate `mfa_enrolment_required`, or from the user menu when not enrolled)                     | `returnTo`                                                                                                                                |
| `/`                                       | Session, in the shell | The shell with an empty main region: the blueprint list is the sidebar                                                                                                     | None                                                                                                                                      |
| `/catalog/$blueprint`                     | Session, in the shell | The entity table of one blueprint: columns from the blueprint schema, sortable identifier, title and updated columns, keyset paging                                        | `sort` (`identifier`, `title`, `updatedAt`), `order` (`asc`, `desc`), `pageSize` (25, 50, 100), `view` (the id of a saved view), `cursor` |
| `/catalog/$blueprint/$entity`             | Session, in the shell | The entity page: header, Details tab (spec and status), Related tab (`entities.listRelated`), Scorecards tab, delete                                                       | `tab` (`details`, `related`, `scorecards`)                                                                                                |
| `/search`                                 | Session, in the shell | Up to 50 results of `GET /v1/search/entities` for the query in the URL                                                                                                     | `q` (at most 100 characters)                                                                                                              |
| `/settings/appearance`                    | Session, in the shell | The name, icon and announcement of the organization, for who may change them ([details](organization-appearance.md)); the not-found page for anyone else                   | None                                                                                                                                      |
| `/settings/teams`                         | Session, in the shell | The teams of the organization, and "Create team", for administrators ([details](teams.md)); the not-found page for anyone else                                             | None                                                                                                                                      |
| `/settings/teams/$team`                   | Session, in the shell | One team: its title and description, its members, and "Delete team", for the same people                                                                                   | None                                                                                                                                      |
| `/settings/integrations`                  | Session, in the shell | GitHub and the accounts that are connected, for administrators ([details](../integrations/README.md)); "You do not have permission" or the not-found page for anyone else  | None                                                                                                                                      |
| `/settings/integrations/$integration`     | Session, in the shell | One integration: its state, its syncs with their problems, its mapping, "Sync now" and "Disconnect"                                                                        | None                                                                                                                                      |
| `/settings/integrations/github/connected` | Session, in the shell | Where GitHub sends the browser back. It takes what GitHub adds out of the address, and connects                                                                            | `state`, `code`, `installation_id`, `setup_action`                                                                                        |
| `/workflows`                              | Session, in the shell | What [waits for the person](../workflows/approvals.md), what they can launch, and for administrators every workflow and "New workflow" ([details](../workflows/README.md)) | None                                                                                                                                      |
| `/new-workflow`                           | Session, in the shell | The JSON of a new workflow, for administrators                                                                                                                             | None                                                                                                                                      |
| `/workflows/$workflow`                    | Session, in the shell | One workflow: "Run" with its form, its runs, and for administrators its JSON and "Delete"                                                                                  | None                                                                                                                                      |
| `/workflow-runs/$run`                     | Session, in the shell | One run: its state, who or what started it, each node, who answered, and the runs that it called. It asks again every 5 seconds until it ends                              | None                                                                                                                                      |
| `/settings/blueprints`                    | Session, in the shell | Every blueprint, and "New blueprint", for administrators ([details](blueprint-editor.md)); the not-found page for anyone else                                              | None                                                                                                                                      |
| `/settings/blueprints/$blueprint`         | Session, in the shell | The editor of one blueprint, with its JSON and "Delete", for the same people                                                                                               | None                                                                                                                                      |
| `/settings/audit-log`                     | Session, in the shell | [Who changed what](audit-log.md), with its filters in the address, for administrators; the not-found page for anyone else                                                  | `kind`, `action`, `blueprint`, `resource`, `from`, `to`, `author`                                                                         |
| `/new-blueprint`                          | Session, in the shell | The same editor, for a new one                                                                                                                                             | None                                                                                                                                      |
| `/settings/workflow-secrets`              | Session, in the shell | The names of the secrets and the key that signs the webhooks, for administrators                                                                                           | None                                                                                                                                      |
| `/scorecards`                             | Session, in the shell | Two tabs: the [scorecards](scorecards.md) of each blueprint, with "New scorecard" for who may create one, and the groups, with "New group" for administrators              | `tab` (`scorecards`, `groups`)                                                                                                            |
| `/scorecards/$blueprint/$scorecard`       | Session, in the shell | One scorecard: how many entities have each level and pass each rule, with links to the table, and its JSON and "Delete" for who may change it                              | None                                                                                                                                      |
| `/new-scorecard`                          | Session, in the shell | The JSON of a new scorecard, from an example of the chosen blueprint                                                                                                       | `blueprint`                                                                                                                               |
| `/scorecard-groups/$group`                | Session, in the shell | One group: the total of each level, a row for each blueprint, and its JSON and "Delete" for administrators                                                                 | None                                                                                                                                      |
| `/new-scorecard-group`                    | Session, in the shell | The JSON of a new group, from an example                                                                                                                                   | None                                                                                                                                      |
| Any other path                            | Public                | The not-found page. Another tenant's blueprint or entity shows the same not-found page inside the shell                                                                    | None                                                                                                                                      |

- **The session gate** (`src/app/session-gate.ts`). The protected routes read
  `GET /v1/me` before their page renders. A `401` sends them to
  `/sign-in?returnTo=<path>`; a gate other than `none` sends them to the gate's
  page. The filter of a catalog table goes along after the `#` of those pages,
  never in `returnTo`. The public pages never read the session, so the reset and invitation
  fragments are gone before any request is made. A `5xx` or a network failure
  fails closed on an error state.
- **The shell** (`src/app/app-shell.tsx`) wraps only the signed-in routes:
  a header (product name, the search trigger, the locale selector, the theme
  toggle and the user menu with name, organization, role, MFA enrolment and
  sign-out), a sidebar of the tenant's blueprints (`blueprints.list`, one page
  of 500, the `_`-prefixed system blueprints last), a skip link, landmark
  regions, the step-up dialog and the command dialog.
- **Search.** `Ctrl`+`K` or `Cmd`+`K`, anywhere, or the header button, opens
  the command dialog: blueprints filtered locally, then entities from
  `GET /v1/search/entities` (`limit` 10) once the query has 2 characters,
  250 ms after the last keystroke, each request aborting the one before. "See
  all results" opens `/search?q=`.
- **Sign-out** posts `/api/auth/sign-out`, clears the query cache and the
  session-bound stores, and goes to `/sign-in` whatever the answer. Any
  `unauthenticated` answer of a query or a mutation does the same, with
  `returnTo`.
- **Errors.** Only the error kind, issue paths and counts are shown, with
  localized text; a server `message` is never shown. The error boundary shows
  a generic message with a reload action, never an error text or stack.

## Internationalization

i18next with react-i18next, in `src/i18n/i18n.ts`. The locales are `en` and
`es`, and the namespaces are `common`, `auth`, `catalog`, `search`, `workflows` and
`scorecards`, one JSON file each under `src/i18n/locales/<locale>/<namespace>.json`. Each file is its
own Vite chunk on the same origin: `common` loads at start, the others when a
page asks for them. There is no HTTP backend and no i18next log output.

- **Locale.** The stored choice (`localStorage` `tayzu.locale`, counted only
  when it is exactly `en` or `es`), else `navigator.language` reduced to its
  language, else `en`. The selector stores the choice, and `<html lang>`
  follows it. The locale lives in the i18next instance, not in a Zustand store.
- **Catalog text.** A blueprint or property title or description is a
  `{ en, es? }` value, shown in Spanish when `es` exists and in English
  otherwise (`localizedText`).
- **Dates and numbers** use `Intl.DateTimeFormat` (`dateStyle: 'medium'`,
  `timeStyle: 'short'`, the browser's time zone) and `Intl.NumberFormat`.

### Adding a key

1. Add the key to the `en` file of its namespace and the same key to the `es`
   file. Every value is a non-empty string.
2. Use it with `useTranslation('<namespace>')` and `t('<key>')`. Any
   `{{placeholder}}` must be the same in both languages.
3. A plural takes `count` (`t('<key>', { count })`) and gets one key per CLDR
   plural category of each language: `_one` and `_other` in English, and
   `_one`, `_many` and `_other` in Spanish. Spanish needs `_many` even when its
   text equals `_other`.
4. Run `pnpm --filter @tayzu/web test`. The parity test, "key parity between
   en and es for every namespace" in `src/i18n/i18n.test.ts`, compares the keys
   without their plural suffix, requires a key to be plural in both languages
   or in neither, requires every category that `Intl.PluralRules` lists for
   each language, and requires the same placeholders.

A new namespace or locale also changes `NAMESPACES` or `LOCALES` and the
lists the parity test expects, which is a test change for the `test-writer`.

## Theme

`system` (the default), `light` or `dark`, stored in `localStorage` under
`tayzu.theme` (`src/state/theme.ts`). The `dark` class on `<html>` drives
Tailwind's `dark` variant, with the color tokens in `src/index.css`.

- **Before first paint.** `index.html` loads `/theme-init.js` as a blocking
  external classic script in `<head>`, so the CSP needs no nonce or hash for
  it. Its commented source is `src/state/theme-init.js`; the
  `tayzu:theme-init` plugin of `vite.config.ts` minifies it (which drops every
  comment) and emits it unhashed at the build root. Never move it to
  `public/`.
- **After start.** The Zustand theme store applies the same rule and, while the
  theme is `system`, follows changes of the operating system's color scheme.
- **Contrast.** Both themes meet the WCAG 2.2 AA contrast ratios, checked by
  axe in both themes on every page (`apps/web/e2e/a11y.spec.ts`). The shadcn
  `--destructive` and light `--muted-foreground` tokens were adjusted for this
  (Q94).

Storage that throws never breaks the theme or the locale: the choice then
holds for the session only.

## Icons and enum colors

A blueprint, an entity and a property can have an `icon`: a name from the
list below. The icon shows in the sidebar, on the home page, in the table, on
the entity page and in the search.

- The API accepts any name. A name that is not in this list draws the default
  icon, a box.
- An entity with no icon shows the icon of its blueprint. A search result
  always shows the icon of its blueprint.
- A property with no icon shows none. Its `icon` cannot be blank or have a
  control or hidden character.

The names (from [Lucide](https://lucide.dev/icons/), in
`apps/web/src/lib/icons/icon-map.ts`):

- **Building blocks**: `box`, `boxes`, `package`, `package-open`, `archive`, `component`, `blocks`, `puzzle`, `layers`, `layout-grid`, `layout-dashboard`, `shapes`, `tag`, `tags`, `folder`, `bookmark`, `star`.
- **Infrastructure**: `server`, `server-cog`, `database`, `database-zap`, `hard-drive`, `cpu`, `container`, `cloud`, `cloud-cog`, `network`, `router`, `ethernet-port`, `cable`, `plug`, `globe`, `wifi`, `satellite`, `rss`, `waypoints`, `share-2`.
- **Code and applications**: `code`, `code-xml`, `braces`, `terminal`, `binary`, `bug`, `git-branch`, `git-merge`, `git-pull-request`, `git-fork`, `flask-conical`, `function-square`, `webhook`, `app-window`, `monitor`, `laptop`, `smartphone`.
- **Delivery and operations**: `rocket`, `workflow`, `hammer`, `wrench`, `settings`, `settings-2`, `sliders-horizontal`, `cog`, `infinity`, `repeat`, `refresh-cw`, `play`, `timer`, `clock`, `calendar`, `history`, `milestone`, `flag`, `construction`, `toggle-left`, `ship`, `truck`.
- **Health and observability**: `activity`, `gauge`, `bell`, `bell-ring`, `siren`, `triangle-alert`, `circle-alert`, `circle-check`, `circle-help`, `info`, `chart-line`, `chart-bar`, `chart-pie`, `trending-up`, `heart-pulse`, `life-buoy`, `eye`, `search`, `scroll-text`, `list-checks`, `target`.
- **Security**: `shield`, `shield-check`, `shield-alert`, `lock`, `lock-open`, `key`, `key-round`, `fingerprint`, `file-key`, `user-check`, `scale`.
- **People and organization**: `user`, `users`, `user-cog`, `contact`, `building`, `building-2`, `briefcase`, `house`, `handshake`, `id-card`, `headset`.
- **Documents and content**: `file`, `file-text`, `file-code`, `file-json`, `book`, `book-open`, `newspaper`, `image`, `video`, `link`, `paperclip`, `clipboard-list`, `clipboard-check`.
- **Messages**: `mail`, `message-square`, `send`, `phone`, `megaphone`, `inbox`.
- **Data and intelligence**: `table`, `funnel`, `bot`, `brain`, `sparkles`, `lightbulb`, `zap`.
- **Business**: `credit-card`, `wallet`, `receipt`, `coins`, `shopping-cart`, `store`, `factory`, `warehouse`, `map`, `map-pin`, `graduation-cap`, `languages`, `palette`, `leaf`.

A property with an `enum` can also have `enumColors`: an object from an enum
value, written as a string, to a color. The value then shows as a label in
that color, in the table and on the entity page. A value with no color shows
as plain text.

The colors are `blue`, `teal`, `green`, `yellow`, `orange`, `red`, `pink`,
`purple`, `brown` and `gray`.

```json
{
  "type": "string",
  "title": { "en": "Priority" },
  "icon": "flag",
  "enum": ["high", "low"],
  "enumColors": { "high": "red", "low": "gray" }
}
```

Each color is a pair of tokens in `src/index.css`, `--enum-<color>-bg` and
`--enum-<color>-fg`, for the light and the dark theme. A test checks that
every pair has a contrast of 4.5:1 or more.

## The table: columns, layouts and views

Each blueprint can have one **layout**, the same for everyone, for its table
and [its entity pages](#the-layout-of-the-entity-page). Each user can
also keep **saved views** of the table, and a view can be shared with the
organization (change
[`047-catalog-ui-customization`](../../openspec/changes/archive/2026-12-23-047-catalog-ui-customization/design.md)).

**Hiding a column is not access control.** The API still returns the value,
and any user can show the column again. Never use a layout or a view to
protect a value.

### The "Columns" panel

"Columns" opens a panel with every column of the blueprint. A checkbox shows
or hides a column, and two buttons move it up or down. The panel works with
the keyboard alone, and a screen reader hears the new position. `Identifier`
is always shown, because it is the link to the entity.

The table changes at once, but the change is only in memory. It is lost when
the user opens another view, another blueprint or another page. To keep it:

- **Save as new view**, for everyone.
- **Update view**, when a view is active and the user may change it.
- **Save for everyone**, when no view is active, for who may change the
  layout. It also saves the current sort. It does not change the entity page.

"Discard changes" goes back to what is stored. "Reset layout" deletes the
layout, and so also the one of the entity page.

If someone else saved first, the save is refused and nothing is lost. "Load
the new version" drops the changes and shows what the other person saved.
While there are unsaved changes, a newer version is not shown.

### The filter

"Filter" opens a panel with the conditions (change
[`005-search-and-query`](../../openspec/changes/archive/2026-12-23-005-search-and-query/design.md)).
"Apply" starts on the first page. With a filter the table calls
`entities.query`, with the time zone of the browser for the dates. Without one
it calls `entities.list`.

**A filter that cannot be used never shows the unfiltered rows.** The table
says why, and offers "Edit filter" and "Remove filter". This happens when the
link is damaged, when a property no longer exists, or when the search is too
slow. When too many searches are running, it also offers "Try again".

### The columns of the scorecards

The table has one more column for each [scorecard](scorecards.md) of the blueprint, after
the others, with the level of each entity. The panel hides and moves them like any column, but
the table cannot be sorted by them. The rows never wait for the levels. When the levels cannot
be read, only those columns say so. A layout keeps the column of a scorecard that
was deleted until somebody saves it again, and the app leaves it out.

### The columns that Tayzu works out

Each [mirror, calculation and aggregation](computed-properties.md) has a column, hidden until somebody
shows it, and is asked for only then. The values arrive after the rows, and the table cannot be sorted by
them. A cell says when its value is being worked out, and asks again every 3 seconds, for one minute.
It also says when the value failed, is too large, or cannot be shown to the person. The page of an entity
has them in "Details", with a mark.

### Saved views

A view keeps the columns, their order, the sort, the page size and the filter.
The selector shows "My views" and "Shared views". "Default" is the layout.

- Another sort, page size or filter is a change of the active view, like a
  column.
- Everyone who can open a shared view can read the values of its filter. The
  dialog that shares it says so.
- While the filter of the link cannot be read, no view can be saved: it would
  be saved with no filter.
- "Share a copy" creates a shared view and keeps the personal one. Only who
  may change the layout can share. The app reads this from `canUpdate` in the
  API's answer, never from the user's role.
- "Rename view" saves the name only.

### What the URL says

Each value comes from the first of these that has it:

1. The URL (`sort`, `order`, `pageSize`, and the filter after the `#`).
2. The active view (`view=<id>` in the URL).
3. The layout of the blueprint. It has no page size and no filter.
4. The defaults: every column in the order of the blueprint, by identifier,
   ascending, 50 rows, with no filter.

- A value that is not in the URL means "from the view or the layout". A value
  that the user chose stays in the URL, even when it equals a default. This
  changes decision Q68 of `003` for this page.
- A `sort` with no `order` is ascending.
- The filter is `#filter=<JSON>`, up to 2,000 characters of JSON. The browser
  never sends what is after the `#`, so a filter, which may hold an email, is in
  no access log. `#filter=` with nothing means "no filter", over a view that has
  one. A longer filter is refused in the panel, but a view can have it.
- Opening a view leaves only `view` in the URL. Another view, sort, page size
  or filter starts on the first page.
- A view that does not exist, or that belongs to someone else, shows the
  layout and the notice "This view does not exist."
- When the layout or the views cannot be read, the table still works and says
  so.

### The layout of the entity page

The layout also has the order of the properties in the Details tab, and which
ones are hidden. It can hide the empty ones too: a property with no value or
an empty list. `false` and `0` are values.

- Spec and Status each keep their own order. A property that the layout does
  not name comes last, shown.
- "Show all properties" shows the hidden and the empty ones in their place,
  for every user. Its number says how many there are.
- With no layout, or when it cannot be read, the page shows every property in
  the order of the blueprint.

"Edit layout" is there for who may change the layout. It opens a dialog with
the same list as the "Columns" panel, one for Spec and one for Status, and
"Hide empty properties". Nothing changes until "Save", and then it changes for
everyone. It does not change the table. If someone else saved first, it works
as in the table: the save is refused, and "Load the new version" drops the
changes.

### The tabs of the pages

A Markdown, a page of another site and the description of an API have their own tab, after the fixed ones:
[Timers and pages in an entity](timers-and-pages.md). In the URL, `tab` is `page:<property>`, or
`status-page:<property>` for one of the status. One that is not there opens "Details".

### In the code

In `apps/web/src/catalog/`: `resolve-columns.ts` applies the order above,
`use-table-draft.ts` holds the unsaved changes and the version they started
from, `table-toolbar.tsx` saves them, `table-url.ts` reads the URL and is the
only place that changes it, `table-errors.tsx` explains a filter that cannot be
used, and `item-order-editor.tsx` is the list
with checkboxes and move buttons. For the entity page, `resolve-details.ts`
splits the layout into Spec and Status, and `entity-layout-dialog.tsx` edits
it.

## Content Security Policy

`apps/api` sends one policy on every response
([ADR-0026](../adr/0026-strict-content-security-policy.md)):

```text
default-src 'self'; script-src 'self'; style-src 'self' 'nonce-<n>';
img-src 'self'; font-src 'self'; connect-src 'self'; media-src 'none';
object-src 'none'; frame-src 'none'; worker-src 'none'; manifest-src 'self';
base-uri 'none'; form-action 'self'; frame-ancestors 'none'
```

With `EMBED_HOSTS`, `frame-src` has those sites instead of `'none'`
([ADR-0050](../adr/0050-pages-of-others-only-from-named-sites.md)).

`<n>` is a fresh 128-bit nonce per response. The API writes it into the
`<meta name="tayzu-style-nonce">` of `index.html` (the build holds the
placeholder `__TAYZU_STYLE_NONCE__`), and `src/main.tsx` hands it to
`get-nonce`'s `setNonce`. The e2e CSP tour found exactly one runtime `<style>`
element, Radix's dialog and menu scroll lock (`react-remove-scroll` through
`react-style-singleton`), always carrying that nonce, so the nonce stays
(Q94).

### Keeping a component within the policy

- **No inline script and no inline style in `index.html`.** The bundle check
  fails on either.
- **No inline `style` attributes** in markup, and no code that builds a
  `<style>` element or a `style` attribute from text. Style with Tailwind
  classes. A React `style` prop is applied through the CSSOM, which the policy
  does not restrict, but no component uses one today; keep it that way unless
  a value can only be computed at runtime.
- **A library that inserts a `<style>` element** must read the nonce through
  `get-nonce`, as Radix does. Check a new one with the CSP tour
  (`apps/web/e2e/csp.spec.ts`), which fails on any violation and records every
  runtime `<style>` element in `$E2E_STATE_DIR/runtime-style-record.json`.
- **No evaluated code.** `eval`, `new Function`, `Function(...)`,
  `document.write`, `document.writeln`, `innerHTML`, `outerHTML` and
  `dangerouslySetInnerHTML` are banned by lint. Zod 4 probes for `new Function`
  when its first object schema is created, which the policy reports even when
  caught, so `src/lib/zod-config.ts` sets `z.config({ jitless: true })` and must
  stay the first import of `main.tsx` (Q91).
- **Same origin only.** No CDN, web font, third-party script or image: icons
  come from `lucide-react`, bundled, and markdown images are not rendered.
  The QR code of `/mfa/enrol` is an inline SVG with no `style`.
- **Leaving the origin** happens only through `src/lib/navigate-away.ts`
  (`navigateToExternal`), for an absolute `https:` Visma Connect URL the API
  returned, after a click.

The Vite dev server has its own looser policy, for `vite serve` only (see
[Running the app](#running-the-app)).

## Browser storage inventory

Design D15. This is the complete list, checked with a search over
`apps/web/src` for `localStorage`, `sessionStorage`, `indexedDB`,
`document.cookie` and persisted stores:

| Storage          | Key                           | Value                                                                                                                                                                     | Written by                                                                                                               | Lifetime                                                                                  |
| ---------------- | ----------------------------- | ------------------------------------------------------------------------------------------------------------------------------------------------------------------------- | ------------------------------------------------------------------------------------------------------------------------ | ----------------------------------------------------------------------------------------- |
| `localStorage`   | `tayzu.theme`                 | `system`, `light` or `dark`                                                                                                                                               | The theme toggle (`src/state/theme.ts`); read by `/theme-init.js` too                                                    | Until changed; kept on sign-out                                                           |
| `localStorage`   | `tayzu.locale`                | `en` or `es`                                                                                                                                                              | The locale selector (`src/i18n/i18n.ts`)                                                                                 | Until changed; kept on sign-out                                                           |
| `sessionStorage` | `tayzu.stepUp.returnTo`       | An in-app path, validated by `safeReturnPath` both ways                                                                                                                   | The "Continue with Visma Connect" click (`src/auth/step-up-return.ts`)                                                   | Deleted when `/step-up/complete` reads it                                                 |
| `sessionStorage` | `tayzu.blueprintDraft`        | The definition of a blueprint, or its [permissions](entity-permissions.md) with the emails in them, that was not saved, with its version, the organization and the person | "Continue with Visma Connect", in a save of the [editor](blueprint-editor.md#the-draft) (`src/state/blueprint-draft.ts`) | Deleted when the editor of any blueprint opens and on sign-out; not used after 15 minutes |
| `sessionStorage` | `tayzu.dismissedAnnouncement` | The version of the dismissed announcement                                                                                                                                 | The dismiss button of the banner (`src/state/dismissed-announcement.ts`)                                                 | Deleted on sign-out, on the sign-in page and when an invitation is accepted               |

Nothing else is stored: no token, password, TOTP secret, backup code,
invitation or reset token, search query or entity, and no cookie is read
or written by script (the session cookie is HTTP-only). The draft of a blueprint
is the only data of an organization. It is written only for the trip to Visma
Connect, and stays in the tab if the person never comes back to the editor. The query cache is in
memory only and is never persisted. The stored step-up path is `/search`
without its query, and on the accept page only `/`. Every storage access is
wrapped in `try`/`catch`, and the app works when storage throws.

## Bundle budget

`pnpm --filter @tayzu/web check:bundle` (`src/build-check/check-bundle.ts`)
runs after the build in CI and in `pnpm ci:local`. It fails when:

- the initial JavaScript is over **350 kB gzip**: every `<script src>` and
  `<link rel="modulepreload">` that `index.html` references, summed (lazy
  chunks, such as the locale files, do not count);
- the icon library is not in a chunk of its own (`assets/icon-map-*.js`), or
  `index.html` loads or preloads that chunk;
- the icon chunk is over **20 kB gzip**;
- `index.html` has an inline `<script>` or a `<style>` element, or references
  an `http:` or `https:` origin;
- any file of `dist/` names a Secret-class variable of
  [Secrets](../security/secrets.md);
- a source file reads `import.meta.env.VITE_*`.

A gitleaks scan of `dist/` runs next to it. The build of 2026-12-22 has about
292 kB gzip of initial JavaScript, almost all of it the one entry chunk, and
an icon chunk of about 16 kB gzip.

## Entity identifiers in URLs

The entity page's path holds the identifier as one segment,
`/catalog/$blueprint/$entity`. The API's request-target rule refuses any path
holding `%` (`002` Q74), so the identifier must travel unencoded (Q36):

- **`@`, `:` and `=` open normally.** The router is created with
  `pathParamsAllowedCharacters: ['@', ':', '=']`, and the API client
  (`src/api/client.ts`) undoes only the `%40`, `%3A` and `%3D` escapes that
  oRPC's `encodeURIComponent` writes. So `team@example.com:prod=1` and a
  `_user` email open. Every other escape stays, `%25` included.
- **An identifier holding `/`, or made only of dots, cannot be opened**
  (`isAddressableIdentifier` in `src/catalog/columns.ts`): the first would need
  `%2F`, and the browser normalizes the second away. Such an entity is listed,
  but its link (`EntityLink`) is a disabled link with no `href` and a visible
  localized note, in the table, the related rows, the command dialog and the
  search page.
- **Telemetry never sees the path.** Every app path exports the span route
  `/{spa}`, so an email in the address bar never reaches a span.

## Running the app

The app needs a built `apps/web/dist` served by `apps/api`, or the Vite dev
server in front of a local API. Node `>=22.22.2` (the root `engines`).

```sh
pnpm --filter @tayzu/web build          # tsc -b, then vite build into apps/web/dist
pnpm --filter @tayzu/web check:bundle   # the bundle check above
pnpm --filter @tayzu/web test           # component tests (Vitest, jsdom)
```

**Served by the API.** Set `WEB_DIST_DIR` to the absolute path of
`apps/web/dist` and start the API as usual (see
[Secrets](../security/secrets.md)). Startup fails unless the directory holds
an `index.html` with the nonce placeholder. Outside the test harness every
origin is `https:`, so a production-like stack needs TLS in front of the API:
the e2e stack below is the way to run one locally.

### The dev server

```sh
pnpm --filter @tayzu/web dev    # http://127.0.0.1:5173
```

- It listens on `127.0.0.1:5173` only, with `strictPort` and
  `server.fs.strict`; never start it with `--host`.
- It proxies `/v1` and `/api/auth` to a local API at `http://127.0.0.1:3000`
  and sends a development-only policy: `script-src 'self' 'unsafe-eval'` plus
  the hash of the React Refresh preamble (no `'unsafe-inline'` scripts),
  `style-src 'self' 'unsafe-inline'`, `ws://127.0.0.1:5173` in `connect-src`,
  and `Referrer-Policy: no-referrer`, `X-Content-Type-Options: nosniff` and
  `X-Frame-Options: DENY`. The build and `vite preview` never carry it.
- The proxy keeps the browser's `Origin`, so an API behind it must list
  `http://127.0.0.1:5173` in `ALLOWED_ORIGINS`, which `loadConfig` accepts
  only with `NODE_ENV=test`. No script starts that combination and no test
  covers it, so a sign-in through the dev server is not a supported path yet.
  For the pages behind a session, use the e2e stack.

### The end-to-end suite

Playwright 1.63.0, Chromium only, specs in `apps/web/e2e/*.spec.ts`, run
against the real stack of `scripts/ci/e2e.sh` (Q91):

```sh
pnpm e2e                         # e2e.sh all: up, test, down
bash scripts/ci/e2e.sh up        # start the stack and seed it
bash scripts/ci/e2e.sh test      # run the whole suite against it
bash scripts/ci/e2e.sh down      # stop everything
```

It needs Docker, `openssl`, a running Cerbos (`scripts/dev/start-cerbos.sh`
or `docker compose up -d --wait cerbos`) and the Playwright Chromium:
preinstalled in the cloud sandbox (`PLAYWRIGHT_BROWSERS_PATH=/opt/pw-browsers`,
revision 1243), or `pnpm --filter @tayzu/web exec playwright install chromium`.
Without Docker `e2e.sh` exits 77, and `pnpm ci:local` reports a `SKIP`, as it
does without a Playwright Chromium. A full run takes 8 to 16 minutes, depending on the machine.

- **The stack.** `up` builds the app, starts PostgreSQL 18 behind verified TLS
  (`sslmode=verify-full`), migrates it, gives the runtime roles random
  passwords, and starts the OIDC stub of `@tayzu/auth` as Visma Connect and the
  API from `main.ts` with `NODE_ENV=production`, `WEB_DIST_DIR` and
  `MOUNT_IDENTITY_ROUTES=true`, both on `127.0.0.1` over plain HTTP.
- **The TLS proxy.** `scripts/ci/e2e-tls-proxy.ts`, a `node:https` proxy used
  only here, serves the app at `https://localhost:8443` and the stub at
  `https://127.0.0.1:8444`, a different site, as Visma Connect is in
  production (Q92). One throwaway CA per run signs the PostgreSQL and proxy
  certificates and its key is deleted. Node trusts it through
  `NODE_EXTRA_CA_CERTS`, and Chromium trusts only that CA and the proxy's
  certificate, by their SPKI hashes (`playwright.config.ts`), never through
  `ignoreHTTPSErrors`.
- **The seed.** `apps/web/e2e/fixtures/seed.ts` creates three tenants through the
  real services (the bootstrap CLI and an in-process app with the recording
  email sender): an admin with TOTP, a member without MFA, a user under a
  temporary password, a Visma Connect user, an invitation, a reset request and
  the catalog data, all with random credentials. It writes them and the
  captured links to `$E2E_STATE_DIR/seed.json` (mode 0600, never printed;
  default state directory `${RUNNER_TEMP:-/tmp}/tayzu-e2e`). A green `all`
  deletes it. Each single-use item belongs to one spec, so after a partial run
  start again with `up` (Q93). The third tenant belongs to the specs of `047`, which
  save layouts, views and an appearance, so no other spec sees them.
- **The guard** (`e2e/fixtures/test.ts`). Specs import `test` and `expect` from
  there, never from `@playwright/test`. A test fails on any
  `securitypolicyviolation`, any console or page error, any `4xx` or `5xx`
  from the app's origin it did not declare, and any request to another origin
  (the stub's only with `allowOidcOrigin`).
- **Expected errors** (Q92). Chromium logs every error answer as a console
  error, including the ones a flow requires (the gate's `401` from
  `GET /v1/me`, a step-up `403`, a not-found `404`). A test declares those as
  `status` and exact pathname pairs, with `test.use({ expectedApiErrors })` or
  `guard.expectApiError(status, path)` before the action. Only a declared
  `4xx` on the app's origin is exempt; a `5xx` never is.
- **Sign-in pacing** (Q93). The stack keeps the production limit of 10 local
  sign-ins per 60-second window per address, and the whole suite shares one
  address. The fixture records each sign-in in a ledger in the state directory
  and, before a test, waits for a quiet window when the sign-ins the test
  declares (`test.use({ signInBudget })`, one by default) would not fit. The
  TOTP step-up spec also waits out the five-minute freshness of its own
  sign-in.
- **Reports.** One worker, no retry, a trace and a screenshot only on
  failure, written under the state directory, outside the repository. A trace
  can hold the run's credentials, so CI uploads the report only on failure and
  keeps it 3 days. The repository is public, so that artifact can be downloaded
  by anyone for those 3 days; this is accepted because every credential is
  random per run and the stack is thrown away when the job ends (D2, D16).
