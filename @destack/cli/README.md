# @destack/cli

Use Destack from the terminal: sign in, install packages and work with a space's objects.

## Overview

`@destack/cli` is `destack`, a command line like kubectl with a command for each object type the space installs, and a few commands for the journeys of a person.
You work with a space from the terminal, and every printed line follows the [Conventions](#conventions).

1. **Accounts**: sign in with `destack login`, and pick a space with `destack switch`.
2. **Objects**: list, get, create and call objects with a command per type the space installs.
3. **Apps**: install packages, and apply stacks, in the space.
4. **Packages**: make packages with `destack new`, change their dependencies with `destack add`, and publish them with `destack publish`.
5. **Output**: read JSON and exit codes in scripts.

For example, this is how you sign in, install a package, and work with its objects.

```sh
destack login
destack switch work
destack installations new --package-id @example/notebooks --name notebooks --wait
destack notebook new --name Plans
destack notebooks name:Plans --watch
```

## Reference

### Accounts

`destack login` signs in through the browser, and `destack switch` sets the space later commands act in.

```sh
destack login
destack whoami
destack switch work
```

`destack` without words lists the commands by journey.

| Journey  | Commands                                                                                    |
| -------- | ------------------------------------------------------------------------------------------- |
| you      | `login`, `logout`, `whoami`, `status`, `mcp`, `self`, `completion`                          |
| spaces   | `switch`, `search`, `batch`                                                                 |
| apps     | `installations`, `open`                                                                     |
| share    | `invitations`                                                                               |
| build    | `new`, `add`, `remove`, `upgrade`, `dev`, `check`, `fix`, `test`, `build`, `publish`, `git` |
| settings | `setting`                                                                                   |

### Objects

Each type the space installs adds a plural and a singular, such as `notebooks` and `notebook`.

```sh
destack notebooks name:Plans --limit 10
destack notebook plans rename --name 'Plans 2027'
```

`installation:noun` picks one installation's type when two share a name.
A filter takes the words people read, such as `status:todo due:<friday assignee:@me`, and `--where` takes its JSON form too.

| Form                                     | What it does                                  |
| ---------------------------------------- | --------------------------------------------- |
| `destack <nouns> [filter]`               | lists objects matching a `@destack/db` filter |
| `destack <nouns> --limit <n> --watch`    | lists a page, and follows changes             |
| `destack <noun> <id>`                    | gets one object, by its identifier or its key |
| `destack <noun> new --<field> <value>`   | creates an object, with a flag per field      |
| `destack <noun> <id> <method> --<field>` | calls a method, with a flag per input field   |

#### Batches

`batch` runs up to 100 calls of any objects as one change, all or none, as the `call` tool of [`@destack/mcp`](../mcp) takes them.
A call named with `as` is `$name` in the later ones, and a terminal shows the command that undoes a change.

```sh
destack batch --input @plan.json
echo '{"object":"task","method":"create","input":{"title":"Ship"}}' | destack batch --input -
```

#### Sharing

`<noun> <id> share` gives a role on a shareable object at once, and `<noun> <id> invite` offers it by `@handle` or email.
`user @me invitations` lists the invitations to the person, and `user @me accept` accepts one.

```sh
destack space desk invite --subject ada@example.com --role editor
destack page P-3 share --subject agent-01a0f4c2-… --role viewer
destack user @me invitations
destack user @me accept --invitation invitation-…
```

`access-request new` asks for access to an object you cannot open, and `access-requests` lists the requests you made or may answer.

```sh
destack access-request new --object page-01a0f4c2-… --role editor
destack access-request access-request-01a0f4c2-… approve
```

`<noun> <id> can <permission>` checks a permission on an object for you, for another person with `--as`, or through an app with `--app`.
It shows the shortest path that allows it, or every path with `--json`.

```sh
destack space desk can write
destack space desk can read --as ada@example.com
destack task T-12 can read --app pages
```

`--subject` and `--as` take a `@handle`, an email, or the identifier of a user, agent, installation or group; a group stands for its members.

```sh
destack space desk can read --as group-01a0f4c2-…
```

### Apps

#### Installations

`installations new` installs a package, and the installation follows the package's latest release.
`installation <name> delete` removes the installation's resources, and `database main purge` removes its data.

```sh
destack installations new --package-id @example/notebooks --name notes --wait
destack installation notes update --input '{"source":{"kind":"release","version":"2026.10.0"}}'
destack installation notes delete --yes --wait
destack database main purge --package-id @example/notebooks
```

#### Plans

`installation <name> plan` shows the plan the installation waits on, and `approvals <id> approve` approves it.

```sh
destack installation notes plan
destack approvals approval-… approve
```

### Packages

#### Development

`destack new` makes a package from a template, and the other commands work on the package in the working directory.
`dev` pushes each save to the installation following it, and `publish` releases the package as its latest.

```sh
destack new @example/notebooks
cd notebooks
destack dev
destack check
destack test --tier unit
destack test --matrix theme.name=destack,enceladus --matrix theme.appearance=light,dark
destack publish
```

#### Traces

A failed or slow test writes its trace below `.destack/test/trace`, and `test trace` sums it by owner against an earlier run.

```sh
destack test trace .destack/test/trace/open-a-notebook-0.otlp.jsonl --baseline before.otlp.jsonl
```

#### Dependencies

`add`, `remove` and `upgrade` change the package's dependencies with Bun, taking a Destack account's packages from the universe and others from npm.
`check` and `test` install them first, and a checkout does not need an install step.

```sh
destack add @ada/charts zod
destack upgrade
destack remove zod
```

`add` refuses Destack's own packages, such as `@destack/object`, which come with the engine.
`add` routes every other Destack scope in `bunfig.toml` to `$DESTACK_REGISTRY`, the universe's address `destack` gives Bun.

```toml
[install.scopes]
"@ada" = { url = "$DESTACK_REGISTRY" }
"@example" = { url = "$DESTACK_REGISTRY" }
```

#### Repositories

`destack git setup` registers `destack` as git's credential helper.

```sh
destack git setup
destack repository new --account account-01996ab0-0000-7000-8000-000000000001 --name site --hosting platform
git remote add origin https://destack.app/@ada/site.git
git push origin main
```

### Output

#### Flags

Every command takes `--space`, `--json` and `--help`, and a command that cannot be undone takes `--yes`.

```sh
destack notebooks --space work--example        # act in another space
destack notebooks --json                    # print JSON, one value a line when following
destack notebook plans delete --yes         # delete without the question
```

#### Exit codes

A failed command prints one error and exits with a status.

```sh
destack notebooks --json || echo "failed with $?"
```

A script reads a misuse or a missing sign-in from the status.

| Status | Means                   |
| ------ | ----------------------- |
| 1      | the command failed      |
| 2      | the command was misused |
| 4      | nobody is signed in     |
| 130    | the command was stopped |

## Conventions

### Lines

Each line is an event, a question, a hint, a heading or a record.
An event, a question and a hint put one word in a gutter of ten characters, so a session's words line up.

```console
$ destack publish
  Building  package '@example/notebooks' 3 outputs
 Published  release '@example/notebooks@2026.11.1'
      next  destack installations new --package-id @example/notebooks

$ destack notebook plans delete
         ?  Delete notebook 'plans'? You cannot undo this. yes/no
   Deleted  notebook 'Plans'

$ destack notebook missing
     error  notebook 'missing' not found
```

### Records

A table lists the name first and the identifier last, a count closes it, and one object opens with its heading.

```console
$ destack notebooks
  TITLE  OWNER  ID
  Plans  ada    notebook-01a2f04e-7c3b-71d0-9a5e-2f6c8d1b3e90
  Ideas  grace  notebook-01a31b7a-1d2e-7f40-8c6b-5a9e0d3f7c12

  2 notebooks

$ destack notebook plans
  Plans  notebook-01a2f04e-7c3b-71d0-9a5e-2f6c8d1b3e90

  owner  ada
```

### Colors

Each treatment has one meaning, and a state is always a word or a glyph too.

| Treatment | Means                                             |
| --------- | ------------------------------------------------- |
| orange    | under way, or where a person acts                 |
| green     | done, or ready                                    |
| red       | failed                                            |
| dim       | secondary: identifiers, labels, details and hints |
| bold      | the heading of one object                         |

### States

A list marks how each row stands with a dot.

| Dot | Means    |
| --- | -------- |
| `●` | ready    |
| `◐` | changing |
| `○` | off      |
| `✕` | failed   |

### Wording

An event gives its noun and quotes its name, and its word's tense shows how it stands.

```console
  Building  package '@example/notebooks'
 Published  release '@example/notebooks@2026.11.1'
     error  cannot run 'delete' on 'notebooks': cannot be undone, so confirm it with --yes
```

### Programs

A pipe gets the same words without the gutter, the margin and the color; a table's rows come tab-separated without a header, and one object as a line per property with a value.
`--json` writes every stored value.

```console
$ destack notebooks | cat
Plans	ada	notebook-01a2f04e-7c3b-71d0-9a5e-2f6c8d1b3e90
Ideas	grace	notebook-01a31b7a-1d2e-7f40-8c6b-5a9e0d3f7c12
```

## Comparison

### kubectl

Plural listings and `--watch` follow kubectl, with the types of the packages a space installs.

| kubectl                          | `destack`                      | Difference                        |
| -------------------------------- | ------------------------------ | --------------------------------- |
| `kubectl get <kind>`             | `destack <nouns>`              | types from the packages           |
| `--selector`, `--field-selector` | `[filter]`, `--where <filter>` | one filter over fields, relations |
| kubeconfig contexts              | `switch`                       | the machine keeps the session     |

### cargo

The gutter of an event follows the right-aligned status words of cargo.

| cargo                 | `destack`              | Difference                           |
| --------------------- | ---------------------- | ------------------------------------ |
| `   Compiling`, green | `  Building`, by state | questions and hints share the gutter |
| `error:` at the edge  | `error` in the gutter  | causes follow as hints               |

### Bun

Dependencies follow Bun's package manager, with Destack scopes routed to the universe.

| Bun                         | `destack`                  | Difference                          |
| --------------------------- | -------------------------- | ----------------------------------- |
| `bun add`, `remove`         | `destack add`, `remove`    | refuses engine packages             |
| `bun update`                | `destack upgrade`          |                                     |
| `bun install`               | `check` and `test`         | they install first                  |
| registries in `bunfig.toml` | `$DESTACK_REGISTRY` routes | one checkout for any universe       |
| lifecycle scripts           | `--ignore-scripts`         | dependencies run no code at install |
