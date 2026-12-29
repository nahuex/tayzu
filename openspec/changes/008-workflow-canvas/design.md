# Design: 008-workflow-canvas

## Context

`006` stores a workflow as a JSON definition with nodes and connections, up to 50 and 100, with no cycle. Only
administrators read and write it, in a text editor, and the server is the one that says if it is good, with the path of
what is wrong. `007` has a page for each run with its steps, as a list.

## Goals / Non-Goals

- **Goals**: to write a whole workflow with no JSON, and to see in a run where it is and which way it went.
- **Non-Goals**: testing a draft (`058`), AI (`009`), inputs in depth (`010`), and several people at once.

## Decisions

### D1. One definition, two views

The definition as JSON is the only thing that is edited and saved. The canvas is a view of it, and each action on the
canvas is a small change of that JSON: what the canvas does not know (a field of a newer version, the order of the fields)
stays as it was. "Steps" and "JSON" are two tabs over one state, so nothing is lost when somebody goes from one to the
other. The canvas needs a JSON that can be read: with one that cannot, it says so and offers the other tab.

It is saved with the same operation, the same `expectedVersion` and the same step-up as today. **There is no new way to
write**, so there is no new permission.

- _Rejected: a format of its own for the canvas_, with a translation in both ways. Two sources of truth differ sooner or
  later.

### D2. Tayzu places the steps

`dagre` places them in layers, from left to right, each time that the graph changes. The positions are not stored: a
definition that comes from the API or from a file has none, two people see the same, and the JSON has no noise. Moving the
view and the zoom are of who looks at it.

- _Rejected: positions in the definition._ They change its version when nobody changed what it does.
- _Rejected: `elkjs`_, whose licenses are EPL or GPL. `dagre` is MIT and enough for 50 steps.

### D3. The panel of a step

A click on the canvas, or its button in the list, opens the panel of a step: its title, the usual fields of its type, and
what comes after it.

- Simple values (address, method, minutes, what to do when it fails, schedule, blueprint) are fields.
- What has a shape of its own (inputs of a form, permissions, headers, body, mapping, conditions of an outlet) is a text
  field with its JSON and its own error. `010` gives the inputs a form.
- An expression is text, as in the JSON. Nothing evaluates it in the browser.
- The identifier comes from the title when the step is added, and after that only the JSON changes it: other steps name it
  in their expressions. Deleting a step deletes its connections, and says which steps name it.

The text of the fields goes to the definition when it is good. "Save" is one for the whole workflow, as today.

### D4. With no dragging

WCAG 2.2 asks for another way to do what is done by dragging (2.5.7). Here it is the first one that is built, and dragging
is the shortcut: "Add a step" is a button with a menu, and "What comes next" in the panel is a list, with the outlet of a
condition or of an approval. The steps are also a list, in the order of the run, that a screen reader, a keyboard and a
phone use: under 640 pixels there is only the list. The canvas is for the mouse: it is hidden from screen readers and
nothing in it takes the focus, because the list says and does the same (Q3).

Undo and redo, up to 50 changes, with buttons and with the usual keys, only while the focus is not in a text.

### D5. The errors

The browser checks only what it needs to draw. The server says what is wrong, as today, with its path
(`/definition/nodes/3/config/url`). The step of that path is marked, in the graph and in the list, with a text and not
only a color, and the panel opens on it with the error in its field, or above all when the field is one of JSON.

### D6. The graph of a run

`getRun` has one field more, `graph`: for each step of **the version of the run**, its identifier, title and type, and the
connections with their outlet. Never the configuration, the addresses, the conditions or the names of the secrets. Who can
see the run sees it: today they see only the steps that started, so this also shows the titles of those that did not.

Each step has its state, with a text: succeeded, failed, waiting, running, cancelled or "Not done". The connections that
the run followed are solid, and the others are dashed. A step of the graph leads to the one of the list of `007`, with its
tries, its log and its links. The list stays, and also has what did not start.

The graph has only what the trigger of the run leads to. Somebody can see a run and not know that the workflow has
other triggers. A step or a connection that this version of Tayzu cannot read gives `null`, and the page says it and has
only the list.

### D7. The library

`@xyflow/react` 13.1.0 (2026-12-10) and `@dagrejs/dagre` 3.1.5 (2026-12-11), both with more than 14 days. They go in a
chunk of their own that only these pages load, with a limit in `check:bundle` of 120 kB with gzip.

- The production CSP has no `unsafe-inline` or `unsafe-eval`. React Flow changes styles from code, which the CSP allows,
  and its CSS goes in the file of the app. Task 2.1 proves it in a browser with the CSP before anything else is built.
- What a tenant writes is drawn as text by React, never as HTML.
- The definition is read into objects with no prototype, as today.

### D8. Testing goes to `058-workflow-test-runs`

In Port, a test runs the draft with invented results for some steps, and the other steps run for real. That is a run of a
definition that nobody published, with its own answer to who can start it, what it can touch, how long it is kept and how
it is told apart in the metrics. It has a migration and probably a policy. It is worth it, after the canvas.

## Observability contract

Nothing new. `workflows.getRun`, `workflows.create` and `workflows.update` have their span and their metric. The browser
sends no telemetry.

## Risks

| Id | Risk | Answer |
| --- | --- | --- |
| T1 | The library needs something that the CSP refuses | Task 2.1 is the first one. If it fails, the graph is drawn with our own SVG and only the list edits |
| T2 | A change on the canvas loses something of the JSON | A test for each action over definitions with unknown fields: only what was asked changes |
| T3 | 50 steps on a slow computer | Measured in task 2.2: less than 100 ms to place them |
| T4 | A title that was private to administrators is now seen by who has the run | D6. The guide says that a title is for everybody who can see a run |

## Resolved decisions

| Id | Question | Decision |
| --- | --- | --- |
| Q1 | Checkpoint 1 | Approved by the human on 2026-12-28 with the four recommended options: testing with invented results goes to `058-workflow-test-runs`; Tayzu places the steps and does not store where; who can see a run sees its graph, with titles and never the configuration; and the parts of a step with a shape of their own are fields of JSON until `010` |
| Q2 | Checkpoint 2, the pull request and the merge | Approved in advance in the same answer: "approve, start with 08, merge and go on", after being asked for it as in `007`. There is no migration and no policy, so there is no Checkpoint 3. If one were needed, it is asked |
| Q3 | Who uses the canvas and who the list | A focus on each box and line would be a second way to do everything, to build and to test, and says less than a list in the order of the run. So the list and the panel do all of it, and the canvas is `aria-hidden` |
| Q4 | Identifiers | The server keeps `trigger` for itself and refuses one that starts with a digit. The one that comes from a title never is one of those |
| Q5 | The link of React Flow in its corner | It is a link to another site inside of what takes no focus, so it is hidden, which its MIT license allows. Its name is below the canvas, and the guide has the link and the license |
| Q6 | What the reviews of the code found | No blocking finding. The graph of a run leaves out the triggers that did not start it and what only they lead to. The page says when a run cannot be drawn. React Flow writes nothing to the console. The two libraries and `getRun` are in the documents of security |
