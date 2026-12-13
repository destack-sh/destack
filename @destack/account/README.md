# @destack/account

Sign people and machines in, and manage their accounts, organizations and spaces.

## Overview

`@destack/account` is the universe's OAuth 2.1 and OpenID Connect issuer over Better Auth: people, machines, accounts, organizations and spaces, and the tokens packages are called with.

1. **Accounts**: create the `user`s, `account`s, `organization`s and `space`s that own what the universe serves.
2. **Sign-in**: sign people in with the `Issuer`, on a computer with a `NativeClient`.
3. **Calls**: call packages as a principal with a `Session`, with a token per package.
4. **Machines**: enroll a `machine`, and prove it with its `MachineKey`.
5. **Names**: address installations, spaces and machines by name, such as with `SpaceAddress`.
6. **Testing**: sign people in through the real issuer in tests with `TestAccount`.

For example, this is how you create a shared account and a space in it.

```ts
import { Region } from "@destack/account/object";
import type accountPackage from "@destack/account/package";
import type { ObjectClient, ObjectsOf } from "@destack/object/client";
import type { Identifier } from "@destack/schema";

/** Create a shared account with a space, and list its spaces. */
export async function createWorkspace(
    client: ObjectClient<ObjectsOf<typeof accountPackage>>,
    user: Identifier<"user">,
) {
    // create the account in the EU region
    const account = await client.account.create({
        scope: user,
        handle: "example",
        name: "Example",
        kind: "shared",
        region: Region.reference("eu"),
    });

    // create a space in it, and find the account's spaces
    await client.space.create({ accountId: account.id, name: "work", title: "Work" });

    return await client.space.findMany({ scope: account.id });
}
```

## Reference

### Accounts

An `account` owns spaces and pays for them, personal or shared, and an `organization` puts people under one name with owners, admins, members and guests.

```ts
import type accountPackage from "@destack/account/package";
import type { ObjectClient, ObjectsOf } from "@destack/object/client";
import type { Identifier } from "@destack/schema";

/** List an account's spaces. */
export async function spaces(
    client: ObjectClient<ObjectsOf<typeof accountPackage>>,
    accountId: Identifier<"account">,
) {
    return await client.space.findMany({ scope: accountId });
}
```

### Sign-in

#### NativeClient

`new NativeClient(options)` signs people in on a computer, and `NativeClient.device` shows the page and code to enter.

```ts
import type { NativeClient } from "@destack/account/native";

/** Sign a person in with a device code, printing where to enter it. */
export async function signIn(native: NativeClient) {
    return await native.device(async ({ url, userCode }) => console.log(url, userCode));
}
```

Each login keeps its own refresh token in the keychain.

| Verb                         | What it does                                                    |
| ---------------------------- | --------------------------------------------------------------- |
| `NativeClient.browser(…)`    | signs in through the browser, with PKCE and a loopback redirect |
| `NativeClient.device(show)`  | signs in with a device code                                     |
| `NativeClient.email(…)`      | signs in, or up, with a mailed code                             |
| `NativeClient.issue(login)`  | refreshes a login's token                                       |
| `NativeClient.forget(login)` | forgets a login and its refresh token                           |

#### Issuer

An `Issuer` signs people in by redirect, code or page session, and `Issuer.signOut` ends a page's session.
It serves its metadata at `/.well-known/openid-configuration`, its keys at `/.well-known/jwks.json`, and its endpoints below `/oauth`.

```ts
import type { Issuer } from "@destack/account/client";

/** Send a sign-in code, then sign out of the page's session. */
export async function signOutAfterCode(issuer: Issuer, email: string) {
    await issuer.sendCode(email);
    await issuer.signOut();
}
```

### Calls

A `Session` calls packages as its principal, and `Session.client` exchanges its token for one per package with RFC 8693's token exchange.

```ts
import type { Session } from "@destack/account/client";
import type { Package } from "@destack/object";
import type { Identifier } from "@destack/schema";

/** Connect to a package in a space, as the session's person. */
export function connectNotes(
    session: Session,
    notes: Package,
    origin: string,
    spaceId: Identifier<"space">,
) {
    return session.client(notes, { partition: spaceId, url: origin });
}
```

Each token's audience is the package it calls.

| Verb                                        | What it does                                     |
| ------------------------------------------- | ------------------------------------------------ |
| `Session.client(handle, endpoint, binding)` | a typed client of a package below an endpoint    |
| `Session.fetch(audience, binding)`          | a fetch with the principal's token for a package |
| `Session.accounts()`, `.objects()`          | clients of the account and object packages       |

### Machines

`new MachineKey(machineId, keychain, environment)` proves a machine with the key in its keychain.
A person signed in on the machine approves its key.

```ts
import { MachineKey } from "@destack/account/client";
import type accountPackage from "@destack/account/package";
import type { Environment } from "@destack/environment";
import type { Keychain } from "@destack/identity";
import type { ObjectClient, ObjectsOf } from "@destack/object/client";
import type { Identifier } from "@destack/schema";

/** Enroll this laptop in an account. */
export async function enrollLaptop(
    client: ObjectClient<ObjectsOf<typeof accountPackage>>,
    machineId: Identifier<"machine">,
    keychain: Keychain,
    environment: Environment,
    accountId: Identifier<"account">,
) {
    // generate the machine's key, and enroll it
    const key = new MachineKey(machineId, keychain, environment);
    await key.enroll(client, {
        accountId,
        name: "laptop",
        kind: "self",
        platform: "macOS",
        architecture: "arm64",
        model: "Mac14,2",
    });
}
```

`MachineKey.rotate` signs the new key with the current one.

| Verb                                 | What it does                                           |
| ------------------------------------ | ------------------------------------------------------ |
| `MachineKey.enroll(client, machine)` | enrolls a new key, through a client a person signed in |
| `MachineKey.rotate(client, account)` | registers a new key, signed with the current one       |
| `MachineKey.assert(endpoint)`        | signs an assertion for a token endpoint (RFC 7523)     |
| `MachineKey.forget()`                | forgets the private key                                |

### Names

The universe serves `destack.app`, spaces' views below `destack.space`, and machines at `destack.computer`.

```ts
import { InstallationOrigin } from "@destack/account/address";

// read an installation's origin
export const origin = InstallationOrigin.parse("notes--work--example.destack.space");
```

`SpaceAddress`, `InstallationOrigin` and `MachineAddress` read and write these names.

| Name                                                         | Is                                              |
| ------------------------------------------------------------ | ----------------------------------------------- |
| `<installation>--<space>--<handle>.destack.space`            | an installation in a space                      |
| `<installation>--<branch>---<space>--<handle>.destack.space` | the same, on a branch                           |
| `<digest>---<space>--<handle>.destack.space`                 | the same, for a branch label over 63 characters |
| `s3--<space identifier>.destack.space`                       | a space's buckets over S3                       |
| `<machine>--<handle>.destack.computer`                       | a machine                                       |

### Testing

`@destack/account/test` has the portable fixtures, such as `HOME`, `TestEntitlement` and `TestDns`.
`TestAccount` needs the host, so it lives in `@destack/account/test/server`: it signs people in through the real issuer, over a test database.

```ts
import { OWNER_EMAIL, TestAccount } from "@destack/account/test/server";

// serve accounts, sign the owner in, and create a space
await using accounts = await TestAccount.open();
const owner = await accounts.signIn(OWNER_EMAIL);
const { accountId, spaceId } = await accounts.createSpace(owner);
```

## Comparison

### Better Auth

Sign-in methods, sessions, passkeys and second factors follow Better Auth, which the issuer runs.

| Better Auth             | `@destack/account`      | Difference                                                   |
| ----------------------- | ----------------------- | ------------------------------------------------------------ |
| sessions                | `Session`               | Every package call sends a token exchanged for that package. |
| the organization plugin | `organization`          | Relationships follow `@destack/access`, like any object.     |
| none                    | `machine`, `MachineKey` | Machines sign in with their own key.                         |
