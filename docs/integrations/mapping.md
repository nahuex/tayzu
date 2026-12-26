# Mapping

The mapping says which entity each object of GitHub becomes. An administrator
edits it as YAML, on the page of the integration. It has the structure that Port
uses, and its expressions are written in [jq](https://jqlang.org/manual/)
([ADR-0012](../adr/0012-jq-instead-of-jsonata.md)).

Saving it asks for a fresh second factor, and starts a full sync. The comments of
the YAML are not kept.

## An example

This is the part of the default mapping for repositories and pull requests. The
whole one is in `packages/integrations/src/adapters/github/defaults.ts`.

```yaml
resources:
  - kind: repository
    selector:
      query: 'true'
    port:
      entity:
        mappings:
          identifier: .full_name | split("/") | join(":")
          title: .name
          blueprint: '"githubRepository"'
          properties:
            description: .description
            language: .language
            visibility: .visibility
            url: .html_url
            defaultBranch: .default_branch
  - kind: pull-request
    selector:
      query: 'true'
    port:
      entity:
        mappings:
          identifier: '"\(.repository.full_name | split("/") | join(":")):pull:\(.number)"'
          title: .title
          blueprint: '"githubPullRequest"'
          properties:
            number: .number
            state: .state
            author: .user.login
            url: .html_url
          relations:
            repository: .repository.full_name | split("/") | join(":")
```

For the repository `api` of the account `acme`, it gives the entity `acme:api`. Its
pull request 12 is `acme:api:pull:12`, related to `acme:api`.

## The parts

| Part               | What it is                                                                                                                                    |
| ------------------ | --------------------------------------------------------------------------------------------------------------------------------------------- |
| `kind`             | What to read: `repository`, `pull-request` or `team`                                                                                          |
| `selector.query`   | An expression. The object is used only when it gives `true`                                                                                   |
| `identifier`       | An expression that gives the identifier of the entity. A number is used as text                                                               |
| `blueprint`        | The name of a blueprint, as a text between quotes inside the YAML text: `'"service"'`. It cannot be another expression, or a system blueprint |
| `title`            | Optional. Without it, the entity keeps the title it has, or takes its identifier                                                              |
| `properties`       | One expression for each property. Without a result, or with `null`, the property is removed                                                   |
| `relations`        | One expression for each relation. It gives an identifier, or a list of them for a relation to many                                            |
| `itemsToParse`     | Optional, next to `entity`. An expression that gives a list, to make one entity for each element                                              |
| `itemsToParseName` | Optional. The name of the element in the other expressions. It is `item` by default                                                           |

A sync changes only the properties and the relations that the mapping names. What a
person wrote in the others stays. A mapping cannot write whether an entity is locked,
or its owner team.

A mapping can have the same kind more than once, with different selectors.

## What an expression sees

It sees the object as the API of GitHub gives it. Two things are added:

- A pull request has its repository in `.repository`.
- With `itemsToParse`, the object also has the element in `.item`.

Only repositories that are in use, with the language Go:

```yaml
selector:
  query: '(.archived | not) and .language == "Go"'
```

One entity for each topic of a repository:

```yaml
kind: repository
selector:
  query: 'true'
port:
  itemsToParse: .topics
  entity:
    mappings:
      identifier: .item
      title: .item
      blueprint: '"topic"'
```

## Do not use `/` in an identifier

The web cannot open an entity whose identifier has a `/`. An entity with one is in
the lists, and its page cannot be opened. GitHub writes the name of a repository as
`acme/api`, so the default mapping changes it to `acme:api`. No name in GitHub can
have a `:`, so two repositories never get the same identifier.

If you change an identifier, the next sync creates new entities and deletes the old
ones. When they are many, it [asks first](operations.md#accept-the-deletions).

## Limits

| What                                            | Limit                        |
| ----------------------------------------------- | ---------------------------- |
| The mapping                                     | 128 KiB                      |
| Resources                                       | 20                           |
| Expressions                                     | 50 in a resource, 300 in all |
| Length of an expression                         | 4,096 characters             |
| Time to check a mapping when it is saved        | 2 seconds                    |
| Time for one page of objects, for each resource | 5 seconds                    |
| Result of one object                            | 1 MiB                        |
| Results of a page of objects                    | 8 MiB                        |
| Entities that wait for the target of a relation | 4 MiB in a sync              |

An expression cannot read the environment, files or other inputs. These functions
are refused: `env`, `$ENV`, `input`, `inputs`, `input_filename`, `debug`, `stderr`,
`halt`, `halt_error`, `import`, `include`, `modulemeta` and `get_search_list`.

## When a mapping is refused

Nothing is saved. The page says the line. The API answers
`CATALOG_VALIDATION_FAILED`, with the path of the part inside the mapping and one of
these messages:

| Message                                                                                                                                       | What to do                                               |
| --------------------------------------------------------------------------------------------------------------------------------------------- | -------------------------------------------------------- |
| `Is not a valid jq expression`                                                                                                                | Correct the expression                                   |
| `Uses a function that is not allowed`                                                                                                         | Remove the function, see [Limits](#limits)               |
| `Must be a literal text between quotes`                                                                                                       | Write the blueprint as `'"name"'`                        |
| `A system blueprint cannot be written by a mapping`                                                                                           | Use a blueprint with no `_` at the start                 |
| `Cannot be written by a mapping`                                                                                                              | Remove the property `locked` or the relation `ownerTeam` |
| `Is not a kind of this source`                                                                                                                | Use `repository`, `pull-request` or `team`               |
| `Is not supported`                                                                                                                            | Remove the key: it is not one of [the parts](#the-parts) |
| `Must be a text`, `Must be an object`, `Must be a list with at least one resource`, `Must be JSON`                                            | Correct the type of that part                            |
| `Is too large`, `Is too long`, `Is nested too deep`, `Has too many resources`, `Has too many expressions`, `Have too many expressions in all` | Make it smaller, see [Limits](#limits)                   |
| `Takes too long, or too much memory, to compile`                                                                                              | Make the expression simpler                              |
| `Has a character that cannot be stored`                                                                                                       | Remove the character                                     |

Two other answers are not about the mapping. `CATALOG_VERSION_CONFLICT` says that
someone changed it while you were editing: load the saved one. And
`CATALOG_LIMIT_EXCEEDED` says that too many mappings were being checked: save again.

A blueprint or a property that does not exist is not checked here. The sync finds it,
and says it as a [problem](operations.md#reasons-of-a-sync).
