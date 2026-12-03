# @destack/connection

Connect external accounts once, and call their APIs with credentials kept in a vault.

## Overview

`@destack/connection` is a credential broker after Nango: declared APIs, connected accounts, and an egress that adds the credential to each call.

1. **Declarations**: declare an API and the scopes its calls need with `defineConnection`, and call it through the bound `ExternalClient`.
2. **Protocols**: set how a `connection` authenticates with a `ConnectionProtocol`, such as an API key or an OAuth grant.
3. **Credentials**: authorize, complete and rotate a `connection`'s credential.
4. **Signatures**: sign HTTP messages by RFC 9421 with `MessageSignature`.

For example, this is how you declare GitHub's API, then call it from your package's server.

```ts
import { t } from "@destack/locale";
import { defineConnection } from "@destack/connection/declare";
import { defineMount, definePackage } from "@destack/object";
import { implementPackage } from "@destack/object/server";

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
    color: "blue",
    resources: [github],
    mounts: [repositories],
});

export default implementPackage(site, (context) => {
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

### Declarations

`defineConnection({ name, spec })` declares a connection, and a stack or a person binds it at install.

```ts
import { defineConnection } from "@destack/connection/declare";

// declare Stripe's API, with no scopes
export const stripe = defineConnection({
    name: "stripe",
    spec: { resource: "https://api.stripe.com", scopes: [] },
});
```

The bound `ExternalClient` has the API's `url` and `ExternalClient.fetch(path, init)`.

| Spec field | What it is                                                     |
| ---------- | -------------------------------------------------------------- |
| `resource` | the API's HTTPS base URL, the protected resource of RFC 8707   |
| `scopes`   | the scopes the calls need, in the authorization server's names |

### Protocols

A connection's `protocol` sets how its calls authenticate, and an `integration` is an external app's OAuth client.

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

#### Authorization

`connection.authorize` answers the page a person approves on, and `connection.complete` takes the redirect's query.

```ts
import type connectionPackage from "@destack/connection/client";
import type { ObjectClient, ObjectsOf } from "@destack/object/client";
import type { Identifier } from "@destack/schema";

/** Start a connection's authorization, answering the page the person approves it on. */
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

#### Rotation

`connection.rotate` stores new material, such as an API key.

```ts
import type connectionPackage from "@destack/connection/client";
import type { ObjectClient, ObjectsOf } from "@destack/object/client";
import type { Identifier } from "@destack/schema";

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

### Signatures

`MessageSignature.sign(request, signer, now, crypto)` answers a copy of a request with its method, target URI and content digest signed (RFC 9421, RFC 9530).
A signer is `{ algorithm, keyId, key }`: an HMAC secret in base64url, or an Ed25519 private JWK.

```ts
import { MessageSignature } from "@destack/connection/signature";
import { BunEnvironment } from "@destack/environment/bun";

// sign an order's post with an HMAC secret
const { crypto } = BunEnvironment.system;
const request = new Request("https://api.example.com/v1/orders", { method: "POST", body: "{}" });
const signer = { algorithm: "hmac-sha256", keyId: "key-1", key: "c2VjcmV0" } as const;
const signed = await MessageSignature.sign(request, signer, Date.now(), crypto);
```

## Comparison

### Nango

Integrations, connections and the credential proxy follow Nango.
Packages declare their APIs instead of naming connections, and never read a credential.

| Nango                                     | `@destack/connection`   | Difference                                                              |
| ----------------------------------------- | ----------------------- | ----------------------------------------------------------------------- |
| an integration                            | `integration`           | The same, or registered dynamically for one connection.                 |
| a connection                              | `connection`            | Kept in the stack's vault, refreshed by its controller.                 |
| `nango.proxy({ endpoint, connectionId })` | `api.fetch(path)`       | Bound by declaration, without naming the connection.                    |
| auth modes: OAuth, API key, basic, …      | `ConnectionProtocol`    | Adds AWS Signature Version 4, HTTP signatures, mTLS and token exchange. |
| the Connect UI                            | `authorize`, `complete` | The calling app shows the page.                                         |
