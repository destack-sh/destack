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
Let `git` sign in as you, and push your first commit:

```sh
destack git setup
git push -u destack.app HEAD
```

Publish your last commit:

```sh
destack publish
```

Add the app to any of your spaces from **Apps**.
