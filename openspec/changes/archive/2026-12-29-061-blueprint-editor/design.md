# Design: 061-blueprint-editor

## Context

`001` has the operations of a blueprint. An update sends the whole definition with the version that it comes from, it is
refused when an entity would not be valid any more (ADR-0010), and it asks a person for a recent verification, as deleting
does. `008` and `010` have an editor of a definition with a form and its JSON, and `012` one with only the JSON.

## Goals / Non-Goals

- **Goals**: an administrator writes a complete blueprint with no JSON, only with the keyboard if they want, and knows what
  a change does before it is done.
- **Non-Goals**: changing who can write one, and changing the entities so that they fit.

## Decisions

### D1. Where it is

- `/settings/blueprints`: every blueprint, with its icon, its title, its identifier and how many properties and relations it
  has. The ones of the system are there, and cannot be changed.
- `/settings/blueprints/$blueprint`: the editor. `/new-blueprint`: the same one, empty.
- "Edit blueprint" in the table of a blueprint, and "New blueprint" on the start page when there is none.
- Only who may create a blueprint sees them, as the page of the integrations does it. The server decides it again.

### D2. One definition, with a form and its JSON

The page has one draft: the JSON that `blueprints.update` gets. The form changes that JSON and the tab "JSON" shows it, so
none of them has something that the other one loses. A key that the form does not know stays as it is.

- Tabs: "Properties", "Relations", "Worked out by Tayzu", "Status" and "JSON". The title, the description and the icon are
  above.
- A list has a row for each one, in its order, which is the order of the table. A row says its name, its type and whether it
  is required, and has "Edit", "Move up", "Move down" and "Delete".
- "Edit" opens a panel with the fields of its type. Nothing is sent until "Save", and "Undo" takes the last change back.
- With a JSON that cannot be read, the other tabs wait until it can.
- Leaving with something that is not saved asks first.

### D3. The fields

- **An identifier** is proposed from the title and can be changed, until it is saved. After that it is fixed: another
  identifier is another property, and the values of the entities would be lost. The page says so.
- **Properties**: text, number, whole number, yes or no, date, link, email, Markdown, YAML, list and object. Then required,
  a default, the values that it allows with their colors, the limits, and the format of a list.
- **Relations**: the blueprint that they point at, one or many, and required.
- **Worked out**: a mirror is a path that is chosen step by step, from the relations of each blueprint. A calculation has its
  type, its format and its expression. An aggregation has its target, what it does, the number, the period, the way and
  its conditions, with the editor of filters of `005`.
- A title has its text in English, and one in Spanish that is optional, as everywhere.
- The icon is chosen from the ones that Tayzu has, with a search. The colors are the ones of `047`.

### D4. What the server refuses

The server is the only one that decides. The form only stops what it knows: an empty name, or one that is twice.

- **A definition that is not good** says it next to its field, opens its panel when it is closed, and the focus goes there.
- **Entities that would not be valid**: up to 10, with a link to each one and what is wrong with it. The draft stays.
- **A property that another one uses**: which ones, and in which blueprint.
- **Somebody saved another version**: "Load the new version" drops the changes, as in the other editors.

### D5. Before it is saved

A save that deletes a property or a relation, or changes its type or its target, asks first, and lists them. It says which
scorecards of this blueprint use them, because their rules could not be checked any more. A workflow or an integration
that uses them is not looked for, and the text says so.

### D6. A recent verification

The API asks for it in each update and delete, not to create.

- With a password and a code, the dialog that exists asks for it, over the page, and then saves.
- With Visma Connect the browser goes away and comes back. The draft is kept in `sessionStorage` for that trip and no
  longer: with the organization, the person, the blueprint and its version, up to 256 KiB. It is deleted when it is read, when
  the session ends, and when it is of somebody else or older than 15 minutes. **Coming back never saves by itself**: the page
  shows the draft, and the person presses "Save".

### D7. What is not here

- **A graph of all the blueprints**, as Port has. The list and the relations are enough to write one, and the canvas of
  `008` is of a workflow. It can be a change of its own.
- **Trying a calculation before it is saved.** It needs an operation that runs jq for a person, with its own limits and
  review. Today the definition says for how many entities it failed, some seconds after the save, and the page shows it.
- **Renaming a property with its values.** It changes every entity.

### D8. Deleting

"Delete" asks to write the identifier. A blueprint with entities, or that another one points at, is refused by the API,
and the page says which it is, with a link to its table.

## Limits

The ones of the API: 200 properties, 50 relations, 20 mirrors, 20 calculations, 10 aggregations and 256 KiB.

## Observability contract

Nothing new: the operations have their spans, and the web app has no telemetry of its own. A draft never goes to a log.

## Risks

| Id | Risk | Answer |
| --- | --- | --- |
| T1 | The form writes something that the JSON did not say, such as a default | A test with every keyword: opening a definition and saving it changes nothing |
| T2 | A definition is large and the page is slow | One panel at a time, and a test with 200 properties |
| T3 | The page makes the first load larger | A chunk of its own, and the check of the bundle |
| T4 | A draft is kept for somebody else on the same computer | D6: its person and its organization, deleted when it is read and at the end of the session |

## Resolved decisions

| Id | Question | Decision |
| --- | --- | --- |
| Q1 | Checkpoint 1 | **Approved by the human in chat on 2026-12-29**, with the pull request and its merge when CI is green: a form and its JSON over one draft (D2), the draft in the browser only for the trip to Visma Connect (D6), and neither a graph nor a trial of a calculation (D7) |
| Q2 | Checkpoint 2, the pull request and the merge | Approved in advance in the same answer: "I approve, start with what follows, and merge". There is no migration and no policy, so there is no Checkpoint 3 |
| Q3 | The security review: no blocking finding, and six others | Four are fixed: JSON that brought the page down, a confirmation that sent more than it listed, text lost on the trip to Visma Connect, and an unfinished condition that was dropped in silence. Two stay: a draft over 256 KiB is not kept for that trip, and one of somebody who does not come back to an editor stays in the tab until they sign out, unused after 15 minutes |
