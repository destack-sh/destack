---
title: Setup
description: Install Destack.
---

# Setup

## With your agent

Ask your coding agent to set up your Destack:

```md
Set up my Destack: https://destack.me
```

The agent reads this page and runs the steps below for you.

## By hand

Install Destack for your user:

```sh
curl -fsSL https://destack.sh/install | sh
```

The script runs on macOS with Apple silicon, and on Linux on arm64 and x86-64.
It downloads the release for your computer and checks the download against its published digest.
On macOS, it also checks the app's signature and notarization.
Then `destack self install` checks every file against the release's signed manifest and installs it.

Sign in yourself, as only you can approve it:

```sh
destack login
```

It shows a code, which you approve in your browser.
An agent stops here and hands this step to you.

Then open your Destack at [destack.app](https://destack.app).

## Updates

Destack updates from its signed release feed.
Choose **Check for Updates…** in the desktop app, or run:

```sh
destack self update
```

To uninstall Destack and keep your data, run:

```sh
destack self uninstall
```
