# @destack/template-blank

Show an empty page with Destack's mark.

## Overview

`@destack/template-blank` is the package `destack new` copies as a new package's start, after `npm init`'s starters.

1. **Creation**: start a new package from it with `destack new`.
2. **View**: show the mark on the brand's orange in its `start` view.

For example, this is how you start a notes package from it.

```sh
destack new @example/notes
```

## Reference

### Creation

`destack new` copies it unless `--template` names another, and gives the copy a fresh identity.
The copy's README starts with its name and description.

```sh
destack new @example/notes ./notes --template @destack/template-blank
```

### View

The `start` view opens at the package's root for anyone.

```ts
import { start } from "@destack/template-blank/view";

// the view's name, "start"
export const name = start.name;
```
