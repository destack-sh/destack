# @destack/connection

Connect external accounts once, and call their APIs with credentials in a vault.

## Overview

`@destack/connection` is a credential broker, like Nango with an egress that adds the credential outside the package.
You declare the APIs a package calls, connect external accounts once, and call the APIs without the credential.

1. **Connections**: declare an API and the scopes its calls need with `defineConnection`, and call it through the bound `ExternalClient`.
2. **Protocols**: set how a `connection` authenticates with a `ConnectionProtocol`, such as an API key or an OAuth grant.
3. **Credentials**: authorize, complete and rotate a `connection`'s credential.
4. **Loans**: lend a person's `connection` to an app of another space with a `loan`.
5. **Signatures**: sign HTTP messages by RFC 9421 with `MessageSignature`.

For example, this is how you declare GitHub's API, then call it from your package's server.

```ts
import { t } from "@destack/locale";
import { defineConnection } from "@destack/connection/declare";
import { defineMount, definePackage } from "@destack/object";
import { defineServer } from "@destack/object/server";

// declare the API and the scopes the calls need
const github = defineConnection({
    name: "github",
    spec: { resource: "https://api.github.com", scopes: ["repo"] },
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

// declare Stripe's API, with no scopes
export const stripe = defineConnection({
    name: "stripe",
    spec: { resource: "https://api.stripe.com", scopes: [] },
});
```

`resource` must be an HTTPS URL, and the credential is for that API only (RFC 8707).

```ts excerpt src/declare/connection.ts
export const ConnectionSpec = schema.object({
    /** The protected resource the credential is for, the API's base URL (RFC 8707). */
    resource: schema.url({ protocol: /^https$/u }),
    /** The scopes the calls need, as the authorization server defines them. */
    scopes: schema.array(schema.string().min(1)).default([]),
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
import type { ConnectionProtocol } from "@destack/connection/object";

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
| `{ kind: "authorization-code" }`          | a token from the code grant with PKCE                     | none, from `authorize`                           |
| `{ kind: "client-credentials" }`          | a token from the client credentials grant                 | none                                             |
| `{ kind: "device-code" }`                 | a token from the device authorization grant (RFC 8628)    | none, from `authorize`                           |
| `{ kind: "installation" }`                | a token an issuer issues for an app's installation        | none, from `authorize`                           |
| `{ kind: "token-exchange", source }`      | a token exchanged for another connection's (RFC 8693)     | none                                             |

### Credentials

#### connection.authorize

An OAuth connection needs a person's approval: `connection.authorize` returns the page the person approves on, and `connection.complete` takes the redirect's query back.

```ts
import type connectionPackage from "@destack/connection/client";
import type { ObjectClient, ObjectsOf } from "@destack/object/client";
import type { Identifier } from "@destack/schema";

/** Start a connection's authorization, and return the page the person approves it on. */
export async function startConnecting(
    client: ObjectClient<ObjectsOf<typeof connectionPackage>>,
    scope: string,
    id: Identifier<"connection">,
) {
    const { url } = await client.connection.authorize({ scope, id });

    return url;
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

### Loans

A person connects an account once in their own home, and a `loan` lets one app of another space use it for one object.
A company's connection cannot be lent, as a loan is for a person's own account.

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
        object: calendar,
        scopes: ["calendar.events"],
    });
}
```

The app calls `loan.lease` for the current credential, and each lease requires that the person is in the app's space and that the account has the `scopes`.

| What happens                      | What the loan does                   |
| --------------------------------- | ------------------------------------ |
| the person leaves the app's space | refuses at once, ends within an hour |
| the person or the app ends it     | ends                                 |
| the connection is removed         | ends                                 |
| the connection is disconnected    | refuses                              |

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

| Nango                                     | `@destack/connection`                         | Difference                                               |
| ----------------------------------------- | --------------------------------------------- | -------------------------------------------------------- |
| integration                               | `integration`                                 | or registered for one connection                         |
| connection                                | `connection`                                  |                                                          |
| `nango.proxy({ endpoint, connectionId })` | `api.fetch(path)`                             | without a connection id                                  |
| auth modes                                | `ConnectionProtocol`                          | adds AWS SigV4, HTTP signatures, mTLS and token exchange |
| Connect UI                                | `connection.authorize`, `connection.complete` | your app shows the page                                  |
