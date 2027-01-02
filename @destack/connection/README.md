# @destack/connection

Connect external accounts once, and call their APIs with credentials in a vault.

## Overview

`@destack/connection` is a credential broker, like Nango with an egress that adds the credential outside the package.
You declare the APIs a package calls, connect external accounts once, and call the APIs without the credential.

1. **Connections**: declare an API and the scopes its calls need with `defineConnection`, and call it through the bound `ExternalClient`.
2. **Protocols**: set how a `connection` authenticates with a `ConnectionProtocol`, such as an API key or an OAuth grant.
3. **Credentials**: connect an account, then authorize, complete and rotate a `connection`'s credential.
4. **Loans**: lend a person's `connection` to an app of another space with a `loan`.
5. **Reports of changes**: take the reports of a provider's `webhook` for a `loan`.
6. **Signatures**: sign HTTP messages by RFC 9421 with `MessageSignature`.

For example, this is how you declare GitHub's API, then call it from your package's server.

```ts
import { t } from "@destack/locale";
import { defineConnection } from "@destack/connection/declare";
import { defineMount, definePackage } from "@destack/object";
import { defineServer } from "@destack/object/server";

// declare the API and the scopes the calls need
const github = defineConnection({
    name: "github",
    title: "GitHub",
    spec: {
        resource: "https://api.github.com",
        scopes: ["repo"],
        protocol: { kind: "authorization-code" },
    },
});
const repositories = defineMount({ name: "repositories", path: "/repositories" });
const site = definePackage({
    title: t`Site`,
    description: t`Show a site's pages.`,
    icon: "globe",
    color: "cyan",
    resources: [github],
    mounts: [repositories],
});

export default defineServer(site, (context) => {
    // read the bound connection
    const api = context.resources.get(github);

    return {
        mounts: {
            repositories: async () => await api.fetch("/user/repos"),
        },
    };
});
```

## Reference

### Connections

A package declares each external API it calls with `defineConnection`, and a stack or a person binds a connected account at install.

```ts
import { defineConnection } from "@destack/connection/declare";

// declare Stripe's API, called with a key
export const stripe = defineConnection({
    name: "stripe",
    title: "Stripe",
    spec: {
        resource: "https://api.stripe.com",
        protocol: { kind: "key", header: "authorization", scheme: "Bearer" },
    },
});
```

`resource` must be an HTTPS URL, and the credential is for that API only (RFC 8707).

```ts excerpt src/declare/connection.ts
export const ConnectionSpec = schema.object({
    /** The protected resource the credential is for, the API's base URL (RFC 8707). */
    resource: schema.url({ protocol: /^https$/u }),
    /** The scopes the calls need, as the authorization server defines them. */
    scopes: schema.array(schema.string().min(1)).default([]),
    /** How the connection authenticates. */
    protocol: ConnectionProtocol,
});
```

Your server calls the API through the bound `ExternalClient`; the egress of the host adds the credential to each call, **outside the package**.

```ts excerpt ../resource/src/declare/external.ts
export interface ExternalClient {
    /** The resource's address below the host's egress that calls go to. */
    readonly url: string;
    /** Call a path below the resource, the egress applying what the resource needs. */
    readonly fetch: (path: string, init?: RequestInit) => Promise<Response>;
}
```

### Protocols

The `protocol` of a connection sets how its calls authenticate, and an `integration` is the OAuth client of an external app.

```ts
import type { ConnectionProtocol } from "@destack/connection/declare";

// send the key as a bearer token
export const bearer: ConnectionProtocol = {
    kind: "key",
    header: "authorization",
    scheme: "Bearer",
};
```

A person supplies the material of the first five kinds, and an `issuer` issues tokens for an app's installations.

| Protocol                                  | How calls authenticate                                    | Material                                         |
| ----------------------------------------- | --------------------------------------------------------- | ------------------------------------------------ |
| `{ kind: "key", header, scheme }`         | an API key in a header, such as `authorization: Bearer …` | `{ key }`                                        |
| `{ kind: "signature", algorithm, keyId }` | HTTP message signatures with `hmac-sha256` or `ed25519`   | `{ key }`                                        |
| `{ kind: "sigv4", region, service }`      | AWS Signature Version 4                                   | `{ accessKeyId, secretAccessKey, sessionToken }` |
| `{ kind: "jwt", issuer, subject }`        | a JWT assertion exchanged for a token (RFC 7523)          | `{ privateKey }`, a private JWK                  |
| `{ kind: "mtls" }`                        | a TLS client certificate (RFC 8705)                       | `{ certificate, privateKey }` in PEM             |
| `{ kind: "authorization-code" }`          | a token from the code grant with PKCE                     | none, from `connect`                             |
| `{ kind: "client-credentials" }`          | a token from the client credentials grant                 | none                                             |
| `{ kind: "device-code" }`                 | a token from the device authorization grant (RFC 8628)    | none, from `connect`                             |
| `{ kind: "installation" }`                | a token an issuer issues for an app's installation        | none, from `connect`                             |
| `{ kind: "token-exchange", source }`      | a token exchanged for another connection's (RFC 8693)     | none                                             |

### Credentials

#### connection.connect

`connection.connect` connects a new account: with `material` at once, and otherwise through the page it returns.
The person approves on that page, and `connection.complete` takes the redirect's query back.

```ts
import type connectionPackage from "@destack/connection/client";
import type { ObjectClient, ObjectsOf } from "@destack/object/client";
import type { Identifier } from "@destack/schema";

/** Start connecting a calendar account, and return the page the person approves it on. */
export async function startConnecting(
    client: ObjectClient<ObjectsOf<typeof connectionPackage>>,
    scope: string,
    redirectUri: string,
) {
    const { id, url } = await client.connection.connect({
        scope,
        spec: {
            resource: "https://www.googleapis.com/calendar/v3",
            scopes: ["https://www.googleapis.com/auth/calendar.events"],
            protocol: { kind: "authorization-code" },
        },
        provider: { handle: "bridge", issuer: "https://accounts.google.com" },
        redirectUri,
    });

    return { id, url };
}

/** Complete a connection's authorization with the query of the redirect back. */
export async function finishConnecting(
    client: ObjectClient<ObjectsOf<typeof connectionPackage>>,
    scope: string,
    id: Identifier<"connection">,
    redirect: URL,
) {
    const parameters = Object.fromEntries(redirect.searchParams);
    await client.connection.complete({ scope, id, parameters });
}
```

The account of the sign-in decides which connection has the credential:

| Sign-in with                       | What `connect` and `complete` do                      |
| ---------------------------------- | ----------------------------------------------------- |
| a new account                      | store its credential in the new connection            |
| an account that is connected       | renew that connection, and delete the new one         |
| the same account with fewer scopes | refuse, and ask for the granted scopes                |
| an app's declared connection       | refuse an account that another connection has already |
| an account of another manager      | refuse, and name the connection                       |

#### connection.authorize

`connection.authorize` signs in to the same account again, and its `scopes` ask for more beside the granted ones.

```ts
/** Ask for the scope to send mail, beside the granted ones. */
export async function requestSending(
    client: ObjectClient<ObjectsOf<typeof connectionPackage>>,
    scope: string,
    id: Identifier<"connection">,
    redirectUri: string,
) {
    const scopes = ["https://www.googleapis.com/auth/gmail.send"];

    return await client.connection.authorize({ scope, id, redirectUri, scopes });
}
```

#### connection.rotate

`connection.rotate` stores new material for a connection, such as a new API key.

```ts
/** Rotate a Stripe connection to a new secret key. */
export async function rotateStripeKey(
    client: ObjectClient<ObjectsOf<typeof connectionPackage>>,
    scope: string,
    id: Identifier<"connection">,
    key: string,
) {
    await client.connection.rotate({ scope, id, material: { kind: "key", key } });
}
```

#### connection.delete

`connection.delete` revokes the credential at the provider and ends every loan.

```ts
/** Disconnect an account. */
export async function disconnect(
    client: ObjectClient<ObjectsOf<typeof connectionPackage>>,
    scope: string,
    id: Identifier<"connection">,
) {
    await client.connection.delete({ scope, id });
}
```

### Loans

A person connects an account once in their own home, and a `loan` lets one app of another space use it for one object.
The `borrower` leases the credential for the `installation`: `@destack/bridge` borrows for a calendar app, and any other app borrows for itself.

```ts
import type connectionPackage from "@destack/connection/client";
import type { ObjectClient, ObjectsOf } from "@destack/object/client";
import type { ObjectReference, Subject } from "@destack/sync";

/** Lend an account to an app that follows a calendar. */
export async function lend(
    client: ObjectClient<ObjectsOf<typeof connectionPackage>>,
    account: ObjectReference,
    app: Subject,
    calendar: ObjectReference,
) {
    return await client.loan.create({
        scope: account.scope,
        parent: account,
        borrower: app,
        installation: app,
        object: calendar,
        scopes: ["calendar.events"],
    });
}
```

A company's connection cannot be lent, as a loan is for a person's own account.
The borrower calls `loan.lease` for the current credential, and each lease requires that the person is in the app's space and that the account has the `scopes`.

| What happens                                         | What the loan does                   |
| ---------------------------------------------------- | ------------------------------------ |
| the person leaves the app's space                    | refuses at once, ends within an hour |
| the person or the app ends it                        | ends                                 |
| the connection is deleted                            | ends                                 |
| `integration.resources` does not list its `resource` | refuses at once                      |

### Reports of changes

Some providers report the changes of every account to one address of the integration, such as a topic.
The `webhook` of an `integration` describes these reports, and `loan.watch` passes them to the borrower.

```ts
import type connectionPackage from "@destack/connection/client";
import type { ObjectClient, ObjectsOf } from "@destack/object/client";
import type { Identifier } from "@destack/schema";

/** Take the reports of a loan's account, and return the target for the provider. */
export async function watch(
    client: ObjectClient<ObjectsOf<typeof connectionPackage>>,
    scope: string,
    id: Identifier<"loan">,
    receiver: string,
    token: string,
) {
    const { target } = await client.loan.watch({ scope, id, receiver, token });

    return target;
}
```

A report has no content, so the borrower reads the account after each report.

| What happens                         | What the borrower gets                                 |
| ------------------------------------ | ------------------------------------------------------ |
| the integration has no `webhook`     | a null `target`                                        |
| the account needs a new sign-in      | a null `target`                                        |
| the person signs in again            | a `POST` with the `token` in `connection-report-token` |
| the account changes                  | a `POST` with the `token` in `connection-report-token` |
| the borrower answers with 404 or 410 | no further reports until the next `loan.watch`         |
| a week passes without a `loan.watch` | no further reports until the next `loan.watch`         |

### Signatures

A `"signature"` connection signs each call with `MessageSignature.sign`, over the method, the target URI and the content digest (RFC 9421, RFC 9530).

```ts
import { MessageSignature } from "@destack/connection/signature";
import { BunEnvironment } from "@destack/environment/bun";

// sign an order's post with an HMAC secret
const { crypto } = BunEnvironment.system;
const request = new Request("https://api.example.com/v1/orders", { method: "POST", body: "{}" });
const signer = { algorithm: "hmac-sha256", keyId: "key-1", key: "c2VjcmV0" } as const;
const signed = await MessageSignature.sign(request, signer, Date.now(), crypto);
```

A signer is an HMAC secret in base64url, or an Ed25519 private JWK.

```ts excerpt src/signature/signature.ts
declare const MessageSignature: {
    /** Sign a request with a base64url HMAC secret or an Ed25519 JWK, returning the signed copy. */
    async sign(
        request: Request,
        signer: {
            readonly algorithm: "hmac-sha256" | "ed25519";
            readonly keyId: string;
            readonly key: string;
        },
        now: number,
        crypto: Crypto,
    ): Promise<Request>;
};
```

## Comparison

### Nango

Integrations, connections and the credential proxy follow Nango.
A package declares the API it calls, and the egress adds the credential outside the package.

| Nango                                     | `@destack/connection`                       | Difference                                               |
| ----------------------------------------- | ------------------------------------------- | -------------------------------------------------------- |
| integration                               | `integration`                               | or registered for one connection                         |
| connection                                | `connection`                                |                                                          |
| `nango.proxy({ endpoint, connectionId })` | `api.fetch(path)`                           | without a connection id                                  |
| auth modes                                | `ConnectionProtocol`                        | adds AWS SigV4, HTTP signatures, mTLS and token exchange |
| Connect UI                                | `connection.connect`, `connection.complete` | your app shows the page                                  |
