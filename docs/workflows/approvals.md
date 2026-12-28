# Approvals

An `INPUT` node asks people something and waits. Each button is a path of the workflow.

```json
{
  "identifier": "approval",
  "title": "Approve the deployment",
  "config": {
    "type": "INPUT",
    "description": "Deploy {{ .outputs.trigger.version }} to production.",
    "userInputs": {
      "properties": { "comment": { "type": "string", "title": "Comment" } },
      "buttons": [
        { "identifier": "approve", "label": "Approve", "variant": "primary" },
        { "identifier": "reject", "label": "Reject", "variant": "danger" }
      ]
    },
    "outlets": [
      { "evaluationMethod": "button", "identifier": "approve", "numOfResponders": 2 },
      { "evaluationMethod": "button", "identifier": "reject", "numOfResponders": 1 }
    ],
    "responders": { "teams": ["platform"], "users": ["ana@example.com"] },
    "timeoutMinutes": 1440,
    "onTimeout": "fail"
  }
}
```

A connection that leaves it has `"sourceOutletIdentifier": "approve"`, or
`"fallback": true` for when the time ends with `"onTimeout": "continue"`.

| Option           | What it is                                                                                     |
| ---------------- | ---------------------------------------------------------------------------------------------- |
| `description`    | What people read, up to 4 KiB after its templates. It is shown as text: no links and no format |
| `userInputs`     | A form, as in a trigger, and from 1 to 5 `buttons`. A `danger` one asks for a confirmation     |
| `outlets`        | One for each button, with how many people have to choose it (`numOfResponders`, from 1 to 20)  |
| `responders`     | `roles`, `users` (emails) and `teams`. Somebody that one of them names can answer              |
| `timeoutMinutes` | 10,080 (7 days) when it is not there, and up to 43,200 (30 days)                               |
| `onTimeout`      | `fail`, or `continue`                                                                          |
| `allowLauncher`  | `true` lets who caused the run answer too                                                      |

The next nodes have `selectedOutlet.identifier`, the button that won, and `responses`: each
one with `buttonIdentifier`, its `inputs`, and `submitterInfo` (`type`, `id`, `respondedAt`).

## Where people answer

_Workflows_ starts with **Waiting for you**, and the menu says how many there are. Nobody gets
an email yet. The page of the run shows who can answer, and who did.

Each person answers once, and cannot change it. The first button that has enough answers
wins, and the others do not count any more.

## Who can answer

- **Only who `responders` names.** An administrator cannot, unless it names them.
- **Never who caused the run**, also when they are an administrator: who launched it, or who
  made the change that started it, also through other workflows. An organization with one administrator needs `"allowLauncher": true`.
- **Never an agent.** It can launch what waits for an approval.

**What it does not cover:**

- **What an agent or an integration did has no known person behind.** Its token does not say
  who holds it. The step and the run say "Tayzu does not know who asked for it". Look for
  who did before you approve, or ask for two people with `numOfResponders`.
- Somebody with two accounts.
- An administrator can change the workflow, and take the approval out. The log has it.

Write in `description` what the person needs to decide. They do not see the inputs of the
run or its other steps.

The decision is [ADR-0043](../adr/0043-who-can-answer-an-approval.md).
