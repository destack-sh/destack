# @destack/vault

Store secrets as encrypted versions and rotate them without redeploying.

## Overview

`@destack/vault` is Destack's secret manager, like GCP Secret Manager with versions encrypted at rest.
You store credentials as numbered versions, and rotate them while deployments run.

1. **Vaults**: declare a vault with `defineVault`, and put credentials into the `vault` object.
2. **Secrets**: declare a secret with `defineSecret`, read the `Secret` in your server, and rotate the `secret` object.
3. **Versions**: read, expire and destroy each version of a `secret` separately.

For example, this is how you declare a vault with a signing key the space generates at install, and read the key in your package's server.

```ts
import type { PackageContext } from "@destack/object/workload";
import { SecretReading } from "@destack/resource";
import { defineSecret, defineVault } from "@destack/vault";

declare const context: PackageContext;

// declare a vault, and a signing key generated in the vault at install
export const keys = defineVault({ name: "keys" });
export const signingKey = defineSecret({
    name: "signing-key",
    generated: { vault: "keys", algorithm: "ES256" },
});

// read the key as a JSON Web Key
const reading = await context.resources.get(signingKey).read();
const key = JSON.parse(SecretReading.text(reading));
```

## Reference

### Vaults

A package that stores credentials, such as OAuth tokens, declares a vault for them.
`defineVault({ name })` declares the vault for the `resources` of `definePackage`, and your server reads the bound vault as a `Vault`.

```ts excerpt src/secret/secret.ts
export interface Vault {
    /** The vault object the binding refers to, which its package's code puts secrets into. */
    readonly reference: ObjectReference;
    /** Read a version of the vault's secret of a name, refusing a secret of any other vault. */
    readonly read: (name: string, selection?: SecretSelection) => Promise<SecretReading>;
}
```

`vault.put` writes a credential as the one version of a secret and destroys the earlier versions.

```ts
import type { MethodCall } from "@destack/object";
import type { Identifier } from "@destack/schema";
import type { Vault } from "@destack/vault";
import { vault } from "@destack/vault/object";

declare const call: MethodCall;
declare const keys: Vault;
declare const secret: Identifier<"secret">;
declare const token: string;

// store the token in the package's vault, as the installation the method runs for
const target = vault.target({
    scope: keys.reference.scope,
    id: vault.identifier(keys.reference.id),
});
const value = { encoding: "text", value: token } as const;
await call.mutate(call.caller, [vault.call("put", { ...target, secret, name: "github", value })]);
```

### Secrets

A package declares each secret its server reads, such as an API key or a signing key.
`defineSecret({ name })` declares a secret an installation binds; with `generated`, the space generates the first version at install.

```ts
import { type Secret, SecretReading } from "@destack/resource";
import { defineSecret } from "@destack/vault";

// a secret the installation binds, and an ES256 key (a P-256 JSON Web Key) the space generates
export const github = defineSecret({ name: "github" });
export const signing = defineSecret({
    name: "signing",
    generated: { vault: "keys", algorithm: "ES256" },
});
```

`Secret.read` returns the version **the deployment captured** as a `SecretReading` (text or base64, up to 64 KiB), and returns it through a rotation too.

```ts excerpt ../resource/src/secret/secret.ts
export interface Secret {
    /** Read the captured version's value. */
    readonly read: () => Promise<SecretReading>;
    /** Read the captured version and the earlier versions still readable, newest first. */
    readonly versions: () => Promise<readonly [SecretReading, ...SecretReading[]]>;
}
```

`Secret.versions` returns the older versions too, so a webhook still accepts signatures of the previous secret during a rotation.

```ts
declare const secret: Secret;
declare const token: string;

// accept a token of any readable version
const readings = await secret.versions();
const isKnown = readings.some((reading) => SecretReading.text(reading) === token);
```

### Versions

Each write to a secret makes a new version, so you can rotate a secret while deployments still read the old version.
`secret.rotate` makes a new version current, and the old version stays readable for `expiresIn` (a day by default).

```ts
import type { ObjectClient, ObjectsOf } from "@destack/object/client";
import type { Identifier } from "@destack/schema";
import type vaultPackage from "@destack/vault/package";

declare const client: ObjectClient<ObjectsOf<typeof vaultPackage>>;
declare const scope: string;
declare const id: Identifier<"secret">;

// rotate a webhook secret, and leave the old version readable for a week
// (without `value`, rotate generates the new value)
await client.secret.rotate({
    scope,
    id,
    value: { encoding: "text", value: "whsec_…" },
    expiresIn: { days: 7 },
});
```

`disable`, `enable` and `destroy` change the state of a version; `currentVersion` of the `secret` sets the version reads return by default.

| State         | Reads                       |
| ------------- | --------------------------- |
| `"enabled"`   | return the value            |
| `"disabled"`  | fail, until `enable`        |
| `"destroyed"` | fail, and the value is gone |

## Comparison

### GCP Secret Manager

Secrets, versions and the states of a version follow GCP Secret Manager.
A deployment reads the version it captured instead of `latest`, and reads it through a rotation too.

| Secret Manager                   | `@destack/vault`         | Difference                                               |
| -------------------------------- | ------------------------ | -------------------------------------------------------- |
| secret                           | `secret`                 | in the `vault` of a space, an account or an organization |
| `latest` alias                   | `currentVersion`         | the only alias                                           |
| `AddSecretVersion`               | `secret.rotate`          | the old version expires after `expiresIn`                |
| `AddSecretVersion`, then destroy | `vault.put`              |                                                          |
| `expire_time` of a secret        | `expiresAt` of a version |                                                          |
| `DeleteSecret`                   | `delete`, then `purge`   | restorable for 30 days until `purge`                     |
| `AccessSecretVersion`            | `Secret.read`            |                                                          |
