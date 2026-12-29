# The editor

An administrator writes a workflow in its page, or in "New workflow". There are two tabs over
the same definition:

- **Steps**: a drawing, a list and a panel. No JSON is needed for the usual things.
- **JSON**: the [definition](definition.md), whole.

A change in one is in the other. "Save" saves the whole workflow, and asks for a fresh second
factor as always. Nothing is saved before that.

## Write the steps

1. "Add a step" has two groups: how it starts, and what it does. If the panel of another step
   is open, the new one follows it.
2. The panel of a step has its title, its fields and "What comes next". A step with ways out,
   such as a condition or an approval, asks which way.
3. A line can also be drawn in the drawing, from the right side of a step to the left side of
   another one.

Things to know:

- The identifier of a step comes from its title when it is added, and then it does not change.
  Expressions use it: the panel says which one it is. Only the JSON changes it.
- What has a shape of its own, such as the ways of a condition or the body of a request, is a
  field with JSON. A field with an error does not change the definition, and "Save" goes to it.
- Deleting a step deletes its connections, and says which steps used what it gave.
- "Undo" and "Redo" keep the last 50 changes. Their keys work when the focus is not in a text.
- Tayzu places the steps. Their positions are not saved, and nobody can move them.
- If the server does not accept something, the step that has it says so and opens.
- A step of a type that the page does not know can be connected, and is changed in the JSON.

## The form

The panel of "Form" and of "Another workflow calls it" has the fields in the order of the
[form](forms.md):

- "Add a field" asks for its title. Its name in the expressions comes from it, and does not change.
- Each field opens to say its type, if it is required, its default, and when it is shown. An
  expression is written as a text, and `true` or `false` is one too.
- "Move up" and "Move down" change the order, and take a field to the page next to it. A field
  only sees the ones before it.
- "Pages", "Rules" and "Where it is offered" are lists with their own fields.

Changing the type of a field takes out what was only of the old one: its default, its choices and
its filter. If the policy of who can start it reads a field that can be hidden, the panel warns:
without a value, a rule such as `!=` does not match.

"Preview" opens the form **that is saved**, and says when there is something that is not. It checks
what is written as the launch does, and never launches.

## With no mouse, or on a phone

The list does everything that the drawing does, and says the same: the order, what follows each
step, and which one has an error. The drawing is hidden from screen readers and is not shown
on a narrow screen.

## The drawing of a run

The page of a run draws **the version that ran**, not the last one. Each step says how it is,
the way that the run took has solid lines, and the rest is dashed. The list below has the same,
with the tries, the log and the links of each step.

**Everybody who can see a run sees the titles of the steps that its start leads to**, also of
those that did not begin. They never see their configuration. Do not write in a title what the people who launch
the workflow should not know.

## What draws it

[React Flow](https://reactflow.dev) and [dagre](https://github.com/dagrejs/dagre), both with the
MIT license. They are in a file that only these pages load. The code is in
`apps/web/src/workflow-graph`. The decisions are in
[ADR-0047](../adr/0047-one-definition-and-no-stored-positions.md).
