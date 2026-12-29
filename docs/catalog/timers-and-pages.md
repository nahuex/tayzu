# Timers and pages in an entity

An entity can have a date that starts something when it comes, and texts and sites that are a page. It is
change [`060-catalog-timer-and-page-properties`](../../openspec/changes/archive/2026-12-29-060-catalog-timer-and-page-properties/design.md).

| Type                 | Definition                                                  | How it is shown                               |
| -------------------- | ----------------------------------------------------------- | --------------------------------------------- |
| Timer                | `"type": "string", "format": "timer"`                       | Its date, and how much is left                |
| Markdown             | `"type": "string", "format": "markdown"`                    | In its own tab                                |
| Page of another site | `"type": "string", "format": "url", "spec": "embedded-url"` | In its own tab, if the installation allows it |
| API                  | `"spec": "open-api"` in a `yaml`, an `object` or a `url`    | In its own tab, with a viewer                 |
| API of events        | `"spec": "async-api"` in a `yaml`, an `object` or a `url`   | In its own tab, as its text                   |
| Link with a text     | `"type": "object", "format": "labeled-url"`                 | The text, and the site where it goes          |
| Proto                | `"type": "string", "format": "proto"`                       | As code                                       |

None of them can be inside of a list, except Markdown. A blueprint has up to 5 timers and 10 properties
with `spec`.

## Timers

The value is a date with a time, such as `2027-01-31T18:00:00Z`. When it comes, the workflows of the
blueprint that [wait for it](../workflows/definition.md#the-end-of-a-timer) start. Tayzu does nothing else:
what the end means is of the workflow.

- It ends once, some seconds after its date. If the worker was stopped, it ends when the worker is back.
- The same value again does nothing. Another one starts it again, and no value stops it.
- **A date that is already in the past** ends at once if it is of the last 24 hours. An older one starts
  nothing, and the page of the entity says so. An import of old data does not start thousands of workflows.
- A property that has values does not become a timer. Make a new one.
- A timer has no default: a fixed date would be in the past for every new entity.

Whoever wrote the date is who the run is for. They cannot approve what it asks, as with any other change,
also when a workflow wrote it for them and its run is already deleted. Who only changed another value of
the entity before the end is not a cause, and can approve: the text of the approval should say what it is for.

## Pages

Each property that is a page has its own tab in the page of the entity, only when it has a value. The
table and "Details" have a link to it. A Markdown, a YAML and a Proto can have 100,000 characters, and an entity 256 KiB.

A Markdown that would take too long to read is shown as its text, and says so: more than 1,000 marks of emphasis or links in
one paragraph, more than 5,000 lines, or more than 32 quotes or lists opened in one line.

### Pages of other sites

A page of another site is the code of others inside of Tayzu, so **the installation says which sites**,
with `EMBED_HOSTS` ([Secrets and settings](../security/secrets.md#pages-of-other-sites)). It has none at
first. The value of a site that is not in the list is valid: its tab has the link, and says why it is not shown.

- Name only sites whose content the company controls. Where anybody can publish, somebody could show a
  false sign-in inside of Tayzu. The list is for every organization of the installation.
- Only `https` addresses, with no port and no user name.
- **A site can refuse to be shown** (with `X-Frame-Options` or `frame-ancestors`), and then the frame stays
  empty. The browser does not tell Tayzu. The site has to allow the address of Tayzu.
- A site with a sign-in often does not work: browsers block the cookies of a site inside of another one.
- `specAuthentication` of Port does not exist: it puts a token of the person in the address of the frame.

Why it is like this: [ADR-0050](../adr/0050-pages-of-others-only-from-named-sites.md).

### The description of an API

The property has the description, OpenAPI 3.0 or 3.1, as text or as an object. An integration or a
pipeline can write it. The viewer shows the operations by group, what each one needs and what it answers.

- It calls nothing: there is no "Try it".
- It does not read an address. A `url` shows its link, and a `$ref` to another place its text.
- One that is too long is shown in part, and says so.

## Links with a text

The value is `{ "url": "https://…", "displayText": "…" }`. The name of the site is always next to the text, so
a text cannot hide where it goes.
