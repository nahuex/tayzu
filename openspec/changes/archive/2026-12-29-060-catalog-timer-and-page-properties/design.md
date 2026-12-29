# Design: 060-catalog-timer-and-page-properties

## Context

`011` was split (D26 of the roadmap) and this is the other half. Four things of today decide most of it:

- A change of an entity is one row of `catalog_change_event`, and `EVENT_TRIGGER` reads those rows (`006` D5).
- The worker of the workflows has turns for each organization, such as the ones of the schedules and the calculations.
- The app is one page for every organization. Its headers let the browser use only its own origin, with `frame-src 'none'`
  and `Cross-Origin-Embedder-Policy: require-corp`.
- Markdown and YAML have a limit of 2,048 characters (ADR-0008).

## Goals / Non-Goals

- **Goals**: something happens when a date comes, once, also after a stop of Tayzu. A runbook, an API and a dashboard are
  read without leaving the entity.
- **Non-Goals**: the deadlines of scorecards (`057`), dashboards (`020`) and documents with versions (`017`).

## Decisions

### D1. A timer

`{ "type": "string", "format": "timer" }`, as in Port. Its value is a date with a time, and it is read, filtered and sorted
as a `date-time`.

- Up to 5 in a blueprint, only in what people write and not in the status, with no `default` and no `enum`. A fixed date
  would be in the past for every new entity.
- The page and the table say how much is left, or that it ended. That is worked out from the date, and never stored.
- A date that exists does not become a timer: the save is refused while an entity has a value in it.
- It is never inside of a list: nothing would happen when it comes. `proto` and `spec` are not there either.

### D2. It ends once

A write that gives a timer another value keeps it in `catalog_timer`, in the same transaction. A turn of the worker looks
every 10 seconds, takes up to 25 that ended, and in one transaction writes their event and takes them out. The turn first
takes the place of the next change, then the entities that nobody is writing, and reads their timers again: one that was
renewed in between does not end, and one that is being written waits for the next turn. It holds nothing that a write can
wait for while it waits itself. So:

- It ends once, also with two workers, and also after a stop, however long: the event has the time at which it is written,
  and the date of the timer apart. With the date of the timer, the triggers would skip it after 24 hours.
- Writing the same value again does nothing. Another value starts it again, and no value takes it out.
- **A value that is already in the past** ends at once if it is of the last 24 hours, and not if it is older. A sync that is
  late still takes an access away, and an import of old data does not start thousands of workflows. The triggers have the
  same 24 hours (`006` D5). An older one is counted in a metric and kept without its date, so that `entities.get` gives
  its name in `ignoredTimers` and the page says that nothing was started.
- An entity that is deleted takes its timers with it, and so does a save of the blueprint that takes the property out.

_Rejected:_ **to look for dates in the entities in each turn.** It is a read of every entity, every 10 seconds, and nothing
says which ones were already told.

### D3. What happens at the end

- One event of the entity, `timer_expired`, by the system actor `timers`, with the name of the property, its date and the
  change that set it. The version of the entity does not change. It is in the log of changes; the app has no page for that
  log yet (`015`).
- `EVENT_TRIGGER` gets `TIMER_PROPERTY_EXPIRED`, the name that Port has in its triggers, with an optional
  `propertyIdentifier` _(not in Port: without it, two timers of one blueprint need a condition)_. `ANY_ENTITY_CHANGE` does
  not have it: a workflow of today would start without anybody asking for it.
- The output has the property in `.event`, and the entity in `.diff.after`. `.diff.before` is `null`.
- **Whoever set the timer is the cause of the run**, and not the time. Otherwise somebody could set one of 1 second to start
  a workflow and then approve it (`055`). Wherever this event is a cause, the change that set the timer takes its place, also
  when a rule of a scorecard breaks because of it (`013`), before or after the event is written.
- **A change that a workflow makes keeps who caused its run** (`cause`, D9). Until now it was read from the run, and a run is
  deleted after 90 days, or with its workflow. A timer can wait for longer, and then the one who caused it all could approve.
  While the run exists it has the last word, because somebody can join it later.
- Many timers of one person count as one author, so nobody makes their own cause unknown with more than 50 of them.
- The cause is who set the date, and not who changed the rest of the entity before it ended. The guide says it.
- A workflow that sets a timer that starts it again counts in the chain of `006` if the timer lasted less than an hour: from
  the change that caused an event to the event, also through a rule.
  With an hour or more it is a repetition that somebody wants, as a schedule.
- Tayzu does nothing else to the entity. What an end means is of the workflow, as in Port.

### D4. Pages in a tab

A property that is a page has its own tab on the page of the entity, with its title, after the ones of today, only when it
has a value. The table and "Details" show a link to that tab.

- **Markdown** is what `format: "markdown"` already is. Its first line stays in the table. It is shown with the same safe
  renderer: no HTML and no images from others.
- The parser takes quadratic time with some texts, so one of 100,000 characters could stop the page for a minute. One that
  is too costly is shown as its text, and says so: more than 1,000 marks of emphasis or links in one paragraph, more than 32
  quotes and lists opened in one line, or more than 5,000 lines. The same when the parser fails.
- The others are chosen with `spec`, as in Port: `embedded-url`, `open-api` and `async-api`. It goes with a `url`, a `yaml`
  or an `object`, and any other pair is refused.
- Up to 10 with `spec` in a blueprint. Markdown has no limit of its own, because it exists today. What a tab has is read
  when it is opened.
- `maxLength` of Markdown, YAML and Proto can be 100,000, and that is their limit without one. A link, an email and a date
  keep 2,048. An entity still has 256 KiB.

### D5. A page of another site

`{ "type": "string", "format": "url", "spec": "embedded-url" }`. It is code of others inside of Tayzu, so:

- **The installation says which sites**, with `EMBED_HOSTS`: up to 20 exact names, `https` only, never the one of Tayzu. The
  header `frame-src` has those names and no other one. It is empty at first, and then nothing changes.
- It is for every organization of the installation. A site where anybody can publish would let one of them show a false
  sign-in inside of Tayzu, so the guide says to name only sites whose content the company controls.
- The app gets the names after the sign-in, with what it already asks for about the session. It shows an address only with
  `https`, exactly one of those names, no port, and no user before the name, as in `https://good@bad`.
- A value of another site is valid, and its tab has a link to it and says why it is not shown.
- The frame has `sandbox` with scripts, forms, its own origin and new windows. It cannot move the page of Tayzu, gets no
  camera, microphone or position, and is not told the path of the page that it is in.
- `Cross-Origin-Embedder-Policy` is left out when there are sites, because with it the browser refuses almost every page of
  others. It protects a feature that Tayzu does not use. The other headers stay.
- A site that does not let others show it stays empty, and the browser tells nobody. So the link is always there.
- A dashboard with a sign-in is often not shown: browsers block the cookies of a site inside of another one.

_Rejected:_ **a list for each organization**, in its settings. The header goes with the page before anybody signs in, so it
would need to allow every site, and only the app would protect from a bad address. **Any site**: a page that looks as the
sign-in of Tayzu, inside of Tayzu.

### D6. The description of an API

`spec: "open-api"` in a `yaml` or an `object`. Tayzu shows it with a viewer of its own: the operations by group, and for
each one what it needs, what it answers and the shape of its data. OpenAPI 3.0 and 3.1.

- It reads only what is in the value: a `$ref` to another place is shown as text, and one that goes in a circle stops.
- It has a limit of depth, of parts, of references that it follows (20,000), of text (300,000 characters in all) and of YAML
  aliases, so that a small text that grows cannot freeze the page. It says that something is left out. Its
  addresses and its descriptions go through the same safe link and the same Markdown as the others.
- With an address, or with something that it cannot read, the tab shows the link or the text, and says why.
- `async-api` is accepted, and is shown as its text.

_Rejected:_ **Swagger UI**, as Port. It is over 1 MB, it needs styles that the headers do not allow, and what it adds is "Try
it", which calls from the browser to addresses that they do not allow either. **To read an address from the server**: it
would let whoever writes an entity use the server to reach others, for a text that an integration can send.

### D7. Links with a text, and Proto

- `{ "type": "object", "format": "labeled-url" }`, as in Port, with the value `{ "url", "displayText" }`. The address has the
  rules of `url`, the text has up to 256 characters, and there is no other key. The name of the site is next to the text,
  also on a phone, so that a text cannot hide where it goes. A filter asks about it as about an `object`.
- `format: "proto"` is a text that is shown as code, as `yaml`, with its limit.

### D8. What is not here

- **`specAuthentication`** is refused with its reason. Port gets a token for the person and puts it in the address of the
  frame, where it stays in the history and in the records of others.
- **"Try it"** and a description from an address (D6).
- Timers, pages and links with a text as the result of a mirror: a mirror of a timer is a date, and one of a page is refused.
- System blueprints do not have them.

### D9. The table

Migration `0028`, with the isolation, the grants and the purge of `0027`:

- `catalog_timer`: `tenant_id`, `entity_id` and `property` (its key), `ends_at`, and `set_seq`, the change that set it.
  `ends_at` is null for one that was too old when it was written. An index by `ends_at` and `tenant_id`. It goes with its entity.
- `catalog_change_event` accepts the action `timer_expired`, and gets `cause` (`jsonb`, null): for a change that a workflow
  makes, who caused its run (`by`, null for a schedule) and if somebody is not known (`unknown`). Only `actor` references go in it.

The worker writes with `tayzu_app` inside of the organization, and `tayzu_workflows` gets `SELECT` on `tenant_id` and `ends_at`
only, to know whose turn it is. An organization that is being deleted has no turn, and the purge has the new table.

## Observability contract

- Span `catalog.timers.turn`, with the organization, `tayzu.catalog.timers.count` and `error.type`.
- Counter `tayzu.catalog.timers`, with `tayzu.catalog.timers.outcome`: `ended`, and `too_old` for a date that was already
  more than 24 hours old when it was written.
- Histogram `tayzu.catalog.timers.lag`, in seconds, from the end to its event. For a date that was already in the past, from
  its write.

Never the name of a property, a value or an address.

## Risks

| Id | Risk | Answer |
| --- | --- | --- |
| T1 | Thousands end at the same time | 25 in each step, and as many steps as fit in 5 seconds of each turn, and the runs wait when the queue is full, as with any event |
| T2 | Somebody uses a timer to hide who starts a workflow | The cause is who set it (D3) |
| T3 | A page of others takes the place of Tayzu | The list of the installation and `sandbox` (D5) |
| T4 | Values of 100,000 characters make the lists slow | Measured with a page of 100 entities before the limit goes up. If it is slower than 1 second, the lists give only the start of each text |
| T5 | `EMBED_HOSTS` in Azure | A setting of `049`, empty until somebody asks for a site |

## Resolved decisions

| Id | Question | Decision |
| --- | --- | --- |
| Q1 | The security review of the design: 2 blocking findings and 9 more | All of them are in the text (D1 to D7, D9): who set a timer is the cause also through a rule, and a stop of more than 24 hours loses nothing. **Orchestrator choice.** |
| Q2 | Checkpoint 1 | **Approved by the human in chat**, with the pull request and its merge when CI is green: the sites that the installation names (D5), a viewer of its own with no "Try it" (D6), a date of more than 24 hours ago starts nothing and says so (D2), and no `specAuthentication` (D8) |
| Q3 | T4, measured with 100 entities that have a Markdown of 100,000 characters each | A page of 100 takes 62 to 75 ms, with 10 MB of JSON in 14 to 24 ms more. It is under a second, so the lists stay as they are. **Orchestrator choice.** |
| Q4 | The security review of the code: 3 blocking findings and 5 more | All fixed or written down. The change keeps who caused its run, because a run is deleted before a long timer ends (D3, D9). The viewer has a total of references and of text (D6), and a costly Markdown is shown as its text (D4). Many timers of one person are one author, and a step ends 25 timers, and not 200. That the cause is who set the date, and not who changed the rest, is in the guide. The new `CHECK` reads the whole log of changes once, which is small today. **Orchestrator choice**, with the options that the review recommended; the column of `0028` is part of Checkpoint 3. |
| Q5 | A rule that breaks in the pass by time, before the event of the timer is written | Whoever set the timer is a cause there too. **Orchestrator choice.** |
| Q6 | The audit of the telemetry | No blocking finding. A turn that gives its place to a write has a `count` of 0 and no error, and the guide says it. **Orchestrator choice.** |
| Q7 | Checkpoint 3 of migration `0028` | **Approved by the human in chat** (2026-12-29): the table `catalog_timer`, the action `timer_expired`, the column `cause`, and what `tayzu_workflows` can read |
| Q8 | Checkpoint 2 | **Approved by the human in chat** (2026-12-29), with the E2E of the last fixes left to CI |
