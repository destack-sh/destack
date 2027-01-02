# Universe runbook

How to run a universe on your own computer, and how to look after the real one.

## Overview

A universe is everything Destack needs to run: accounts, spaces, machines, and the apps on top.
The real one is at `https://destack.app`, and you can run your own on your laptop.

1. **Local universes**: run the whole platform on your own computer with `just local`.
2. **Roots**: change the infrastructure of production with OpenTofu.
3. **Root keys**: see who can touch the keys that encrypt everything else.
4. **Releases**: get a new version of the platform out to people.

If you just want to try something, this is all you need:

```sh
just local universe --universe scratch
```

## Reference

### Local universes

We keep two local universes around: one to live in, and one to break.

| Universe  | What it's for                                                          | Port | PostgreSQL                                         |
| --------- | ---------------------------------------------------------------------- | ---- | -------------------------------------------------- |
| `main`    | your actual notes and tasks, so it refuses anything that would wipe it | 4100 | its own server on port 4105                        |
| `scratch` | everything you try out; a crash can take it with it                    | 4110 | the tests' server on port 55432, fast but not safe |

Run `just local` to see what you can do.
All of these work on `main` unless you add `--universe scratch`.

| Command                    | What it does                                                   |
| -------------------------- | -------------------------------------------------------------- |
| `just local universe`      | runs the universe until you press Ctrl-C                       |
| `just local reset`         | throws everything away and starts fresh (not on `main`)        |
| `just local restart`       | restarts a running universe with your latest code              |
| `just local publish`       | publishes the packages you changed                             |
| `just local desktop`       | runs the universe and opens the desktop app, already signed in |
| `just local cli <command>` | runs the CLI against the universe                              |

Everything a universe stores is in `~/.destack-local/<name>/`, no matter which checkout you start it from.
When something goes wrong, look at the log first:

```sh
tail -f ~/.destack-local/scratch/universe.log
```

### Roots

The infrastructure of production is split into a few OpenTofu roots that you change one at a time.
Their code is in `src/deployment/roots/`, and OpenTofu encrypts their state and plans because both contain secrets.

| Root       | What you type                      | What's in it                                         |
| ---------- | ---------------------------------- | ---------------------------------------------------- |
| `access`   | `access`                           | who can do what, both people and GitHub workflows    |
| `global`   | `global`                           | domains, mail, and the buckets we ship releases from |
| `universe` | `production universe`              | the database, the universe server, files, and a KMS key |
| `region`   | `production eu` or `production us` | the region server, space bucket, alarms, and a KMS key  |

### Servers

Production runs three Linux servers behind Cloudflare with Authenticated Origin Pulls.

| Server     | Region         | Size        | Storage          | Role                                       |
| ---------- | -------------- | ----------- | ---------------- | ------------------------------------------ |
| `universe` | `eu-central-2` | `t4g.small` | 20 + 20 GiB gp3  | accounts, placements, and `universe.destack.app` |
| `eu`       | `eu-central-1` | `c8g.large` | 20 + 100 GiB gp3 | EU spaces, `destack.app`, and EU relay     |
| `us`       | `us-east-1`    | `c8g.large` | 20 + 100 GiB gp3 | US spaces and US relay                     |

Unattended security updates install kernel and package fixes automatically and reboot during maintenance if required.

### Root keys

The keys that encrypt our data are themselves encrypted with a KMS key in AWS, one for the universe and one for each region.
Lose a KMS key and its data is gone for good, so we split up who can do what:

| To do this                          | You need to be                                                           |
| ----------------------------------- | ------------------------------------------------------------------------ |
| encrypt a new key                   | signed in to our AWS account                                             |
| decrypt a key                       | the AWS user of that root (not a person)                                 |
| change who can use it, or delete it | one of the `kms_operators`; AWS waits 30 days before it deletes anything |

### Release environment

The release workflow uses OIDC to assume `destack-platform-deploy` in AWS and rolls out the published binary over SSM.
Secrets for each server live in AWS Secrets Manager, not in GitHub.

## Examples

### Start over

You broke `scratch`, or you just want a clean one.
The new universe signs you in and publishes every app you have checked out in `~/Destack/destack.app/`.

```sh
just local reset --universe scratch
```

### Try out a change

If you only changed the engine, a restart is enough.
If you changed a package that people install, publish it too.

```sh
just local restart --universe scratch
just local publish --universe scratch
```

### Shut `main` down completely

Ctrl-C stops the universe, but its PostgreSQL keeps running in the background.

```sh
just postgres stop main
```

### Change the infrastructure

Look at the plan first; `platform deploy` shows it again and waits for your yes.
If you change several roots, start with `global`, then the universe, then the regions.
If a server gets a new address, deploy `global` again afterwards, as `global` points the domains at the servers.

```sh
cd @platform/universe
bun run src/main.ts platform validate
bun run src/main.ts platform diff production universe
bun run src/main.ts platform deploy production universe
```

### Release the platform

There is nothing to run by hand here: only the release workflow is allowed to publish, so you start that instead.

```sh
cd @platform/distribution
bun run release
```

### Approve an update

Sometimes a new version of an app wants access to more than before.
It then waits for your approval, and the old version simply keeps running.

```sh
destack approvals --space @destack
destack approvals <id> approve --space @destack
```

### Deploy a server binary

Connect to the server over SSM and roll out the latest signed release with the installed binary.
The installed binary stages the new release and hands off to it so the new release writes its own service unit and checks `/readyz`.
If `/readyz` fails after restart, the previous release comes back automatically.

```sh
/opt/destack/current/bin/destack self deploy machine
```

### Add a second server to a region

Change `server_count` from `1` to `2` in the region's variables and deploy the region root.
The additional server launches in a second availability zone at `<machine>-2--platform.destack.computer` and shares the regional S3 bucket and KMS key for space capacity and manual failover (`destack universe replace`).
The region's relay (`relay-<region>.destack.computer`) points at server 1 alone and does not survive the loss of server 1 without a load balancer.

```sh
cd @platform/universe
bun run src/main.ts platform deploy production eu
```

### Replace a lost server

An operator notices a lost server from the `server_status` CloudWatch alarm (2 minutes of failed status checks) and raises each affected space's placement epoch to the replacement machine.

```sh
cd @platform/universe
bun run src/main.ts platform deploy production eu
```

After the replacement server boots and enrolls, replace placements from the lost machine to the replacement in one transaction on the universe host; each space restores automatically from `archives/<spaceId>/` on its first request (or gradually in batches of 8 for sleeping spaces with alarms), waiting up to 20 s for closing confirmation if the lost server did not confirm closing before stopping.

```sh
sudo -u destack /opt/destack/current/bin/destack universe replace <lost-machine-id> <new-machine-id>
```

### Roll back a cutover

Never run `tofu destroy` on `universe`, `eu`, or `us`.
Point DNS back in `global` and stop the new services instead.

```sh
cd @platform/universe
bun run src/main.ts platform deploy global
```

### Set up a new production universe

Seeding installs finance, creates our plans and prices, and points `destack.app` at Home.
Do this from your own computer, signed in as the operator, and again whenever a plan changes.

```sh
cd @platform/universe
bun run src/main.ts platform seed production
```

To let people connect Google as well, give it our Google client too:

```sh
export GOOGLE_BRIDGE_CLIENT_ID=… GOOGLE_BRIDGE_CLIENT_SECRET=…
bun run src/main.ts platform seed production
```

For email within seconds, set where Gmail reports changes before seeding as well:

```sh
export GOOGLE_BRIDGE_TOPIC=… GOOGLE_BRIDGE_AUDIENCE=… GOOGLE_BRIDGE_SENDER=…
```
