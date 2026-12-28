---
title: Make an app
description: Make, run and publish an app.
---

# Make an app

## With your agent

Ask your coding agent for the app you want:

```md
Make me a Destack app for the books I read: https://destack.sh/docs/app
```

The agent reads this page and runs the steps below for you.

## By hand

Make a package under your handle, and run it:

```sh
destack new @florian/reading
cd ~/Destack/destack.app/@florian/reading
destack dev
```

`destack dev` prints the app's address in the sandbox space of your computer.
The app changes there on each save.

## Files

| File             | What it declares                                   |
| ---------------- | -------------------------------------------------- |
| `src/package.ts` | The app: its title, icon and color                 |
| `src/object/`    | The objects: their fields, permissions and methods |
| `src/view/`      | The views: their routes and components             |

## Add an object

An object is what your app keeps, such as a wish.
Declare it in `src/object/wish.ts`, and export it from `src/object/index.ts`:

```ts
import { through } from "@destack/access";
import { space } from "@destack/account/object";
import { argument, plural, t } from "@destack/locale";
import { defineObject, field, Layout, presentable } from "@destack/object";
import { schema } from "@destack/schema";

/** Every wish, the newest first. */
const ALL = Layout.of({
    name: "all",
    title: t.context("title")`All wishes`,
    orderBy: { createdAt: "desc" },
    display: { kind: "list" },
});

/** Something a person wants. */
export const wish = defineObject(
    {
        name: "wish",
        plural: "wishes",
        icon: "gift",
        title: t`${plural(argument("count"), { one: "wish", other: "wishes" })}`,
        scope: space,
        access: {
            permissions: { read: through("scope", "read"), write: through("scope", "write") },
        },
        fields: {
            /** What it is. */
            title: field.string(schema.string().min(1)).labeled(t.context("label")`title`),
        },
        traits: [presentable({ layouts: [ALL] })],
    },
    (method) => ({
        create: method.create({ permission: "write", title: t.context("action")`New wish` }),
        update: method.update({ permission: "write" }),
        delete: method.delete({ permission: "write" }),
    }),
);
```

Add `"./object": "./src/object/index.ts"` to the `exports` of `package.json`.
Then list the type in the `objects` of `src/package.ts`, and of the view that shows it.

A view reads and changes it with `useClient`:

```tsx
import { For, useClient, useQuery } from "@destack/view";
import { wish } from "../object/index.ts";

/** List the wishes, the newest first. */
export function Wishes() {
    const client = useClient({ wish });
    const wishes = useQuery(() => client.wish.findMany({ orderBy: { createdAt: "desc" } }));

    return <For each={wishes()}>{(each) => <p>{each.title}</p>}</For>;
}
```

Your terminal and your agents have the same methods once the app is in a space:

```sh
destack wish create --title "A red bicycle"
destack wishes
```

## Test

Check the types and the style, then run the tests:

```sh
destack check
destack test
```

A scenario opens a view and acts on it like a person.
Take a screenshot after each step, in light and dark:

```sh
destack test --tier scenario --observe screenshot.png --matrix theme.appearance=light,dark
```

The screenshots are in `.destack/test`.

## Publish

Your app is a Git repository at `https://destack.app/@florian/reading.git`.
Publish your last commit, which also pushes it:

```sh
destack publish
```

Add the app to any of your spaces from **Apps**.
