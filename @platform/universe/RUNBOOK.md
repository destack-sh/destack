# Deployment runbook

Deploy the platform Destack operates: its universe and managed machines on Cloudflare over OpenTofu roots, or the local universe on this computer.

## Commands

`src/main.ts` runs every deployment command as `<noun> <verb> [arguments]`, which the recipes and the release workflow call.

```sh
bun run src/main.ts platform validate            # platform: validate, format, format-check, init, diff, build, deploy, publish, seed
bun run src/main.ts custody seal production      # custody: seal
bun run src/main.ts site deploy                  # site: deploy
bun run src/main.ts local universe               # local: universe, reset, publish, seed, login, desktop, cli
```

## Deployments

`Deployment` is the platform deployed for one universe: its address, its tag, each region's machine and relay origin, and where its mail goes.
The address is the universe's origin with the domains of its spaces, machines and site, and the platform's home routes its hostnames.
`Deployment.cloudflare` reads production, and `Deployment.local` reads a local universe on its loopback ports.

```ts
const production = Deployment.cloudflare("production", host); // https://destack.app, tag latest
const local = Deployment.local(LocalPorts.at(4100), host); // http://destack.localhost:4100, tag local
local.universe.domains; // { space: "space.localhost", machine: "computer.localhost", site: "site.localhost" }
production.machineOrigin(REGIONS[0]); // https://eu-central--platform.destack.computer
```

`Cloudflare` runs a Cloudflare deployment: `deploy` applies the roots and releases the Workers, `release` deploys the Workers alone, and `seal` seals the keys the custody record lacks.
Each step of a release can run again, and changes only what differs.

1. **Deploy**: `platform deploy production` applies the roots and releases the Workers.
2. **Publish the platform**: `platform publish production` publishes the checkout's releases through the universe, signed in as the workflow's trusted publisher.
3. **Publish the apps**: publish each app again, so that a new space finds its packages in the Workers.
4. **Approve the platform's updates**: `destack approvals --space @destack` lists what waits in the platform's home, and `destack approvals <id> approve --space @destack` approves it, signed in as the operator.
   Until then the home goes on serving the releases before, the sign-in page's among them.
5. **Seed**: `platform seed production` installs finance and the site, sells the plans of `@platform/pricing`, and routes the domains, signed in as the operator.
   It runs on the operator's computer, which needs Destack installed, running and signed in at `https://destack.app`.

Before release 2026.12.188, look for updates that wait or were rejected, as it deploys both without asking:

- `destack approvals --space @destack` lists those of the platform's home, and rejecting one does not stop it.
- Count the users in the account database, and look at the spaces of any person among them.

Until Home is published, no page signs the operator in, so sign in with `destack login --email <email>`.

`platform seed` refuses a changed price, which only archiving replaces.
It registers the Google client of `@bridge/google` from `GOOGLE_BRIDGE_CLIENT_ID` and `GOOGLE_BRIDGE_CLIENT_SECRET`.
Google accounts need this client.

## Local universe

`just local` runs a universe on loopback, with its database on `just postgres up`.
A fresh local universe signs the operator in, accredits the platform's publishers, seeds the platform's home, and publishes Home, Tasks and Pages from `~/Destack/destack.app/`.

| Command                                 | What it does                                                   |
| --------------------------------------- | -------------------------------------------------------------- |
| `just local universe`                   | Serve the universe until Ctrl-C.                               |
| `just local universe --runtime workerd` | Serve it on workerd, as production runs.                       |
| `just local reset`                      | Drop its database, directory and machine, then serve it fresh. |
| `just local restart`                    | Restart it on the checkout's code, without publishing.         |
| `just local publish`                    | Publish the checkout's platform releases to the universe.      |
| `just local desktop`                    | Serve it and run the desktop app on its device, signed in.     |
| `just local cli <command>`              | Run the cli on its device.                                     |

Each local universe keeps its own database, directory and block of ports, so several run side by side.

| Universe            | Database         | Directory       | Ports                                                          |
| ------------------- | ---------------- | --------------- | -------------------------------------------------------------- |
| default             | `destack_local`  | `target/local`  | 4100 universe and eu-central, 4101 this computer, 4102 us-east |
| `--universe <name>` | `destack_<name>` | `target/<name>` | the next free block: 4110, 4120, …                             |

## Workers

`WorkerScript` deploys the entries: the universe's `@destack/universe/cloudflare/worker`, and per region `@destack/machine/cloudflare/worker` with its Tail Worker `@destack/machine/cloudflare/tail`, which posts each space's traced CPU time and Durable Object fetches to the space's object.
The universe's Worker and `BunUniverse` are `@destack/universe`'s own hosts; each opens the distribution's releases from its layer, and every other release at its publisher's forge.
The platform region's machine serves the universe's domain: it hands the universe's paths to the universe, through its binding on Workers and in process on Bun, and serves the rest from the routes of the platform's home, Home's start among them.

```sh
# serve the local universe and managed machines as Workers, as production runs them
just local universe --runtime workerd
# seal the keys custody/production.json lacks under each root's KMS key, once per key, then commit the record
bun run --cwd @platform/universe custody seal production
# apply global, universe, eu and us, and deploy each Worker with the checkout's releases as its
#  static assets, the record's sealed keys and its KMS access key
bun run --cwd @platform/universe deploy production
```

### Bundles

Each bundle carries the data its deploy supplies as `destack:` modules, since a Worker variable holds at most 5 KB.

```ts
import distribution from "destack:distribution"; // the distribution's manifest
import universe from "destack:universe"; // the universe's declaration
```

## Key custody

Each Worker's root keys are sealed by an AWS KMS key, as Vault's auto-unseal and the Kubernetes KMS provider seal theirs.
The record `custody/<universe>.json` holds ciphertexts and public keys only: root key versions generated inside KMS (`GenerateDataKeyWithoutPlaintext`), and each machine's P-256 key, generated once by `custody seal` and encrypted for that machine.

```json
{
    "universe": { "seal": "alias/destack-universe", "rootKey": ["<ciphertext>"] },
    "machines": {
        "<machine id>": {
            "seal": "alias/destack-eu-central",
            "rootKey": ["<ciphertext>"],
            "publicKey": "<P-256 public key>",
            "key": "<ciphertext>"
        }
    }
}
```

A Worker unseals both with one `Decrypt` each per isolate.

```ts
const keyring = await Envelope.keyring(env.DESTACK_ROOT_KEY);
const machineKey = await Envelope.open(env.DESTACK_MACHINE_KEY);
```

### Key boundaries

Who may use, change or reach the root keys.

- **Keys:** the universe root and each region root declare their key, its replica in a second region of the same jurisdiction, and the Worker's IAM user.
- **At rest:** no root key exists in the clear; the account may generate and encrypt under the keys, never decrypt, so the record is committed.
- **Decrypt:** only a Worker's IAM user decrypts, under its own `owner` context, and every unwrap lands in CloudTrail.
- **Network:** the key policy names no source addresses, as Cloudflare publishes none for Workers' outgoing requests.
- **Access keys:** the operator deploys each Worker's access key, so alert on any `Decrypt` by a `*-kms` user outside a Worker's start.
- **Sealing:** `custody seal` generates only missing keys and refuses a key sealed under another KMS key; rewrap it, never regenerate it, as regenerating orphans everything it sealed.
- **Deploys:** they only read the record, and refuse it when it lacks a key or keeps one under another key than its root's.
- **Operator:** the Identity Center role `kms_operators` creates the root keys and their Workers' IAM users, and alone may repolicy, regrant or replicate a key.
- **Deletion:** no IAM principal may disable or schedule the deletion of a root key, so only the account's root user can.
- **Deploy role:** it creates no key, tag or key policy and seals nothing, so a deploy that would change a key fails until the operator applies it.
- **Policy rewrite:** the operator can grant itself `Decrypt` by rewriting a key's policy, behind Identity Center's sign-in MFA and CloudTrail.
- **Pipeline:** the state it reads holds the Workers' access keys and the code it deploys decrypts, so the GitHub `production` environment's required reviewer is the boundary against a compromised pipeline.
- **Tags:** root keys carry `destack-root` from their creation, and the Workers' IAM users sit under the `destack-kms-decrypt-boundary` permissions boundary.
- **Loss:** losing the record loses the roots.

## Roots

The roots `access`, `global`, `universe` and `region` live under `src/deployment/roots` with the modules `database`, `kms` and `worker`, and `deployment/<universe>.tfvars` configures each per universe.
Each root keeps its own remote state, which the operator plans and applies through the deployment commands.

```sh
bun run src/main.ts platform validate                 # validate every root offline
bun run src/main.ts platform diff production universe # plan
bun run src/main.ts platform deploy production us     # plan and apply one root
```

### State encryption

Each root's state and plans are encrypted under the KMS key `alias/destack-state` in `eu-central-1` with OpenTofu's `aes_gcm` over `aws_kms`, which only the deploy role and the operator may use.
The operator applies the universe and region roots first, which creates their keys, and the deploy role applies them afterwards.
Only an operator applies the access root, which holds every platform identity, the workflows' roles and the people's permission sets.
A state written before encryption moves under the key once.

1. Add the blocks below beside `state` in the root's `encryption.tf`.
2. Apply the root as the operator.
3. Remove both blocks.

```hcl
method "unencrypted" "migrate" {}

state {
    method = method.aes_gcm.state
    fallback {
        method = method.unencrypted.migrate
    }
}
```

## Environment

The GitHub `production` environment holds only the secrets and variables the deploy and publish jobs use.

```yaml
production:
    secrets:
        [
            CLOUDFLARE_COMPANY_API_TOKEN,
            GH_CLIENT_SECRET,
            GOOGLE_CLIENT_SECRET,
            MICROSOFT_CLIENT_SECRET,
        ]
    variables: [DESTACK_OPERATOR]
```
