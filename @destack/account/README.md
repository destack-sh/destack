# @destack/account

Sign people and machines in, and manage their accounts, organizations and spaces.

## Overview

`@destack/account` is the universe's sign-in service, like Better Auth behind an OAuth 2.1 and OpenID Connect issuer.
You sign people and machines in, manage their accounts, organizations and spaces, and call packages with a token for each.

1. **Accounts**: create the `user`s, `account`s, `organization`s and `space`s that own what the universe serves.
2. **Sign-in**: sign people in with the `Issuer`, or on a computer with a `NativeClient`.
3. **Calls**: call packages as a principal with a `Session`, with a token per package.
4. **Machines**: enroll a `machine`, and prove it with its `MachineKey`.
5. **Names**: address installations, spaces and machines by name, such as with `SpaceAddress`.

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
import type { Subject } from "@destack/sync";

/** List an account's spaces. */
export async function spaces(
    client: ObjectClient<ObjectsOf<typeof accountPackage>>,
    accountId: Identifier<"account">,
) {
    return await client.space.findMany({ scope: accountId });
}
```

An `agent` is a principal of an account or an organization, like a GitHub App's bot account.
A relationship that makes a person its editor lets the person act as the agent with `Identity.exchange`.

```ts
import { agent } from "@destack/account/object";
import type objectPackage from "@destack/object/package";

/** Create an agent in an account, and let a person act as it. */
export async function createAgent(
    accounts: ObjectClient<ObjectsOf<typeof accountPackage>>,
    objects: ObjectClient<ObjectsOf<typeof objectPackage>>,
    accountId: Identifier<"account">,
    person: Subject,
) {
    const created = await accounts.agent.create({ scope: accountId, name: "Writer" });
    await objects.relationship.create({
        object: agent.reference(accountId, created.id),
        relation: "editor",
        subject: person,
    });

    return created;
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

The keychain stores a refresh token for each client.
`NativeClient.issue` stores the next refresh token before it sends its digest as `successor`, so a client can repeat a refresh whose answer was lost.

```ts excerpt src/native/client.ts
export class NativeClient {
    /** Sign people in with an issuer, the keychain's refresh tokens and the client's logins. */
    constructor(options: NativeClientOptions);
    /** Sign a person in through the browser with PKCE and a loopback redirect. */
    async browser(
        open: (url: string) => Promise<void>,
        stepUp?: StepUp | AssuranceDenial,
        signal?: AbortSignal,
    ): Promise<Login["row"]>;
    /** Sign a person in with a device code. */
    async device(
        show: (started: Pick<DeviceSignIn, "url" | "userCode">) => Promise<void>,
        signal?: AbortSignal,
    ): Promise<Login["row"]>;
    /** Sign a person in with a code mailed to their email, or sign a new person up. */
    async email(
        email: string,
        ask: (started: EmailSignIn) => Promise<string>,
        signUp?: schema.Input<typeof SignUp>,
    ): Promise<Login["row"]>;
    /** Refresh a login's account token, storing the next refresh token. */
    issue(signedIn: Login): Promise<string>;
    /** Forget a person whose client was withdrawn: their refresh token, key and login here. */
    async forget(current: Login["row"]): Promise<void>;
}
```

#### Issuer

An `Issuer` signs people in by redirect, code or page session, and `Issuer.signOut` ends a page's session.
The issuer serves its metadata at `/.well-known/openid-configuration` (with Client ID Metadata Documents and RFC 8707 space `/mcp` resources), its keys at `/.well-known/jwks.json`, and its endpoints below `/oauth`.

```ts
import type { Issuer } from "@destack/account/client";

/** Send a sign-in code, then sign out of the page's session. */
export async function signOutAfterCode(issuer: Issuer, email: string) {
    await issuer.sendCode(email);
    await issuer.signOut();
}
```

A mailed code signs a person in, or up, and a second factor follows where they set one.

```ts excerpt src/client/issuer.ts
export class Issuer {
    /** Mail a person a sign-in code. */
    async sendCode(email: string): Promise<void>;
    /** Sign a person in with a mailed code, a second factor following where they set one. */
    async signIn(email: string, code: string): Promise<SignInStep>;
    /** Sign a new person up with a mailed code and their profile. */
    async signUp(email: string, code: string, signUp: SignUp): Promise<void>;
    /** Sign the browser's person out, ending its session, and list the origins it signed in to. */
    async signOut(): Promise<readonly string[]>;
    /** Read the person the browser's session signs in, undefined for a signed-out browser. */
    async person(): Promise<
        { readonly id: Identifier<"user">; readonly email: string } | undefined
    >;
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

Each token's audience is the package it calls, and a host binds it to the space, account or machine it serves.

```ts excerpt src/client/session.ts
export class Session {
    /** Create a fetch calling a package with the principal's tokens, bound as asked. */
    fetch(audience: PackageId, binding: TokenBinding = {}, stepUp?: StepUp): Fetch;
    /** Connect to a package on a host, locating it anew at each call. */
    endpoint(audience: PackageId, host: SessionHost = "universe"): ClientOptions;
    /** Read and call a package's objects on a host over HTTP. */
    client<Handle extends Package>(handle: Handle, host: SessionHost = "universe");
    /** List the addresses of the spaces the person can open. */
    async spaces(this: Session<UserIdentity>): Promise<SpaceAddress[]>;
}
```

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

`MachineKey.rotate` registers a new key through a client signed with the current one.

```ts excerpt src/client/machine-key.ts
export class MachineKey {
    /** Prove a machine's identity with the key in its keychain, in an environment. */
    constructor(machineId: Identifier<"machine">, keys: Keychain, environment: Environment);
    /** Enroll this machine with a new key through a client the approving user signed in. */
    async enroll(
        client: ObjectClient<ObjectsOf<typeof accountPackage>>,
        enrollment: Enrollment,
    ): Promise<Machine>;
    /** Register a new key through a client signed with the current key. */
    async rotate(
        client: ObjectClient<ObjectsOf<typeof accountPackage>>,
        accountId: string,
    ): Promise<void>;
    /** Sign an assertion of this machine for a token endpoint now (RFC 7523). */
    async assert(endpoint: string): Promise<string>;
    /** Forget the machine's private key. */
    async forget(): Promise<void>;
}
```

### Names

The universe serves `destack.app`, spaces' views below `destack.space`, and machines at `destack.computer`.

```ts
import { InstallationOrigin } from "@destack/account/address";

// read an installation's origin
export const origin = InstallationOrigin.parse("notes--work--example.destack.space");
```

`SpaceAddress`, `InstallationOrigin` and `MachineAddress` read and write these names.

| Name                                                         | Is                                         |
| ------------------------------------------------------------ | ------------------------------------------ |
| `<installation>--<space>--<handle>.destack.space`            | an installation in a space                 |
| `<installation>--<branch>---<space>--<handle>.destack.space` | an installation on a branch                |
| `<digest>---<space>--<handle>.destack.space`                 | a branch whose label is over 63 characters |
| `s3--<space identifier>.destack.space`                       | a space's buckets over S3                  |
| `<machine>--<handle>.destack.computer`                       | a machine                                  |

## Examples

### Test a sign-in

`TestAccount` signs people in through the real issuer, over a test database.

```ts
import { OWNER_EMAIL, TestAccount } from "@destack/account/test";

// serve accounts, sign the owner in, and create a space
await using accounts = await TestAccount.open();
const owner = await accounts.signIn(OWNER_EMAIL);
const { accountId, spaceId } = await accounts.createSpace(owner);
```

## Comparison

### Better Auth

Sign-in methods and sessions follow Better Auth, which the issuer runs, passkeys WebAuthn and authenticator apps RFC 6238.
A session calls each package with a token exchanged for that package.

| Better Auth             | `@destack/account`      | Difference                         |
| ----------------------- | ----------------------- | ---------------------------------- |
| sessions                | `Session`               | one token per package              |
| the organization plugin | `organization`          | relationships of `@destack/access` |
| none                    | `machine`, `MachineKey` | machines sign in with their key    |
