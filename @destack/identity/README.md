# @destack/identity

Prove who a principal is and store the keys that prove it.

## Overview

`@destack/identity` is a small key management service, like AWS KMS inside the process, with jose's tokens.
You derive and seal keys under labels, rotate the keys of identities, and sign and verify tokens.

1. **Keyrings**: encrypt and derive keys under a `Label` with a `Keyring`, kept in a `Keychain`.
2. **Recipients**: seal bytes to a `Recipient`'s P-256 key.
3. **Identities**: sign and rotate an `Identity`'s keys with `IdentityOperation`s, and prove key possession with a `Proof`.
4. **Tokens**: sign, encrypt and verify tokens and key sets with `Jws`, `Jwe`, `Jwt` and `Jwks`.
5. **AWS**: store root keys under an AWS KMS key, and sign requests to AWS.

For example, this is how you generate a keyring, encrypt a secret under a label, and seal it to a recipient.

```ts
import { BunEnvironment } from "@destack/environment/bun";
import { LocalKeyring, Recipient } from "@destack/identity";

// open a keyring with a fresh root key
const environment = BunEnvironment.system;
const keyring = await LocalKeyring.read(LocalKeyring.generate(environment), environment);

// encrypt a secret under a label, then decrypt it
const label = { label: "@example/notes/secret", context: "space-1" };
const plaintext = new TextEncoder().encode("hello");
const ciphertext = await keyring.encrypt(plaintext, label);
const decrypted = await keyring.decrypt(ciphertext, label);

// seal the secret to a recipient
const recipient = await Recipient.generate(environment);
const sealed = await Recipient.of(recipient.key, environment).seal(plaintext, label);
```

## Reference

### Keyrings

#### Keyring

A `Keyring` encrypts under its active root key, and decrypts under the root key version of a ciphertext.

```ts
import type { Keyring } from "@destack/identity";

/** Derive a space's column key. */
export async function columnKey(keyring: Keyring, space: string) {
    return await keyring.derive({ label: "@destack/db/column", context: space });
}
```

A ciphertext is a compact JWE bound to its `Label`.

```ts excerpt src/keyring/keyring.ts
/** A process's one root of custody. */
export interface Keyring extends Deriver {
    /** Encrypt bytes under the active root key, binding an encryption context. */
    readonly encrypt: (plaintext: Uint8Array<ArrayBuffer>, context: Label) => Promise<Ciphertext>;
    /** Decrypt a ciphertext under the root key version it refers to. */
    readonly decrypt: (ciphertext: Ciphertext, context: Label) => Promise<Uint8Array<ArrayBuffer>>;
    /** Derive a secret under a label from every root key version, newest first. */
    readonly deriveEach: (
        label: Label,
    ) => Promise<readonly { readonly version: number; readonly secret: Uint8Array<ArrayBuffer> }[]>;
}
```

A `Keyring` is also a `Deriver`, which derives secrets and private keys under labels.

```ts excerpt src/derivation/derivation.ts
/** What derives secrets and private keys under labels. */
export interface Deriver {
    /** Derive a 256-bit secret under a label. */
    readonly derive: (label: Label) => Promise<Uint8Array<ArrayBuffer>>;
    /** Derive a P-256 private key under a label, as a JSON Web Key. */
    readonly derivePrivateKey: (label: Label) => Promise<PrivateKey>;
}
```

`LocalKeyring` stores its root keys as text, in a process's secret or a keychain, and `LocalKeyring.open` creates them once.

```ts
import { BunEnvironment } from "@destack/environment/bun";
import { LocalKeyring } from "@destack/identity";
import { BunKeychain } from "@destack/identity/bun";

// open the host's keyring in the system keychain
const environment = BunEnvironment.system;
const keychain = new BunKeychain("app.destack.host", environment.files, { kind: "system" });
const keyring = await LocalKeyring.open(keychain, "root", environment);

// derive the machine's signing key from it
const machineKey = await keyring.derivePrivateKey({ label: "@example/machine", context: "" });
```

`LocalKeyring.rotate` adds an active root key beside the others.

```ts excerpt src/keyring/keyring.ts
export class LocalKeyring implements Keyring {
    /** Write a new keyset in the text of a process's secret, its first root key at version 1. */
    static generate(environment: KeyringEnvironment): string;
    /** Open the keyset a process's secret stores. */
    static read(text: string, environment: KeyringEnvironment): Promise<LocalKeyring>;
    /** Open the root keys a keychain stores under a name. */
    static open(
        keychain: Keychain,
        name: string,
        environment: KeyringEnvironment,
    ): Promise<LocalKeyring>;
    /** Store a new active root key beside the others. */
    static rotate(
        keychain: Keychain,
        name: string,
        environment: KeyringEnvironment,
    ): Promise<LocalKeyring>;
    /** Forget a root key version, refusing the active one and one the keychain does not store. */
    static retire(
        keychain: Keychain,
        name: string,
        version: number,
        environment: KeyringEnvironment,
    ): Promise<LocalKeyring>;
    /** Import independently generated 256-bit root keys by version. */
    static async import(
        active: number,
        values: ReadonlyMap<number, Uint8Array<ArrayBuffer>>,
        environment: KeyringEnvironment,
    ): Promise<LocalKeyring>;
}
```

#### Label

A `Label` is `{ label, context }`: a package-namespaced purpose, and what the key binds to.
A label encodes like MLS labels: `destack 1.0 ` and the label after a one-byte length, then the context after a two-byte length.

```ts
import type { Label } from "@destack/identity";

// the key of a space's encrypted columns
export const label: Label = { label: "@destack/db/column", context: "space-0199…" };
```

#### Keychain

A `Keychain` stores a computer's secrets by name, and `Keychain.update(keychain, name, change)` changes one, retrying a lost race.

```ts
import { type Keychain } from "@destack/identity";

/** Read a stored token, or nothing. */
export async function token(keychain: Keychain) {
    return await keychain.load("token");
}
```

`Keychain.saveIf` writes only while no one changed the secret.

```ts excerpt src/keychain/keychain.ts
/** Where a host stores its secrets by name, such as its machine key and its root keys. */
export interface Keychain {
    /** Read a secret, absent before one was stored. */
    readonly load: (name: string) => Promise<string | undefined>;
    /** Store a secret, replacing the one stored before. */
    readonly save: (name: string, value: string) => Promise<void>;
    /** Store a secret if the stored one equals the expected one, and report whether it did. */
    readonly saveIf: (
        name: string,
        expected: string | undefined,
        value: string,
    ) => Promise<boolean>;
    /** Forget a secret. */
    readonly remove: (name: string) => Promise<void>;
    /** Forget a secret if the stored one equals the expected one, and report whether it did. */
    readonly removeIf: (name: string, expected: string) => Promise<boolean>;
    /** Lock a name exclusively until disposed. */
    readonly lock: (name: string) => Promise<AsyncDisposable>;
}
```

A computer without a keychain uses a file per service.

| Keychain                                                       | Where it stores                                             |
| -------------------------------------------------------------- | ----------------------------------------------------------- |
| `new BunKeychain(service, files, { kind: "system" })`          | the system's Keychain, Credential Manager or Secret Service |
| `new BunKeychain(service, files, { kind: "file", directory })` | a file per service, for a computer without a keychain       |
| `new MemoryKeychain(secrets)`                                  | memory, lost with the process                               |

### Recipients

A `Recipient` is a P-256 public key as base64, and `Recipient.seal` encrypts bytes to it.

```ts
import { BunEnvironment } from "@destack/environment/bun";
import { Recipient } from "@destack/identity";

// seal a note to a recipient's key
const environment = BunEnvironment.system;
const { key } = await Recipient.generate(environment);
const label = { label: "@example/notes/share", context: "note-1" };
export const sealed = await Recipient.of(key, environment).seal(
    new TextEncoder().encode("hi"),
    label,
);
```

`Recipient.derive` makes a recipient from a keyring under a label.

```ts excerpt src/recipient/recipient.ts
export class Recipient {
    /** Generate a recipient with both halves of a fresh key. */
    static async generate(environment: Pick<Environment, "crypto" | "random">): Promise<Recipient>;
    /** Derive the recipient of an identity's root secret under a label. */
    static async derive(
        deriver: Pick<Deriver, "derivePrivateKey">,
        label: Label,
        environment: Pick<Environment, "crypto" | "random">,
    ): Promise<Recipient>;
    /** Read a recipient from its public key, to seal to it. */
    static of(key: string, environment: Pick<Environment, "crypto" | "random">): Recipient;
    /** Seal bytes to the recipient, binding a context both sides give. */
    async seal(plaintext: Uint8Array<ArrayBuffer>, context: Label): Promise<Ciphertext>;
    /** Open bytes sealed to the recipient. */
    async open(ciphertext: Ciphertext, context: Label): Promise<Uint8Array<ArrayBuffer>>;
}
```

### Identities

#### Identity

An `Identity` has up to three signing keys, up to five rotation keys, and its operation's digest.
An `IdentityOperation` sets a `subject`'s next keys after the `previous` operation, signed by a rotation key.

```ts
import type { Crypto } from "@destack/environment";
import { type Identity, IdentityOperation, type PublicKey } from "@destack/identity";

/** Sign the operation making a new key the identity's active signing key. */
export async function rotateSigningKey(
    subject: string,
    identity: Identity,
    next: PublicKey,
    rotationKey: CryptoKey,
    crypto: Crypto,
): Promise<string> {
    // keep the current key as the previous one
    const signingKeys = [next, ...identity.signingKeys.slice(0, 2)];
    const operation = {
        subject,
        previous: identity.digest,
        signingKeys,
        rotationKeys: identity.rotationKeys,
    };

    return await IdentityOperation.sign(operation, rotationKey, crypto);
}
```

The operation lists the new signing key first.

```ts excerpt src/identity/identity.ts
export const IdentityOperation = Object.assign(identityOperation, {
    /** Sign an operation with a rotation key's private half. */
    sign(operation: IdentityOperation, rotationKey: CryptoKey, crypto: Crypto): Promise<string>;
    /** Verify a signed operation against rotation keys. */
    async verify(
        signed: string,
        rotationKeys: readonly PublicKey[],
        crypto: Crypto,
    ): Promise<number | undefined>;
    /** Read a signed operation without verifying its signature, refusing a malformed one. */
    read(signed: string): IdentityOperation;
    /** Digest a signed operation, as the next operation refers to it. */
    digest(signed: string, crypto: Crypto): Promise<Digest>;
}
```

#### Proof

A `Proof` is an ES256 JWT of type `key-proof+jwt`, keyed by RFC 7638 thumbprint, and follows DPoP.

```ts
import { Proof } from "@destack/identity";

/** Report whether a token is a proof. */
export function isProof(token: string) {
    return Proof.is(token);
}
```

`Proof.verify` checks the request too when the proof signs one.

```ts excerpt src/proof/proof.ts
export class Proof {
    /** Sign a proof for a subject. */
    static async sign(
        privateKey: CryptoKey,
        publicKey: PublicKey,
        subject: string,
        now: number,
        environment: Pick<Environment, "crypto" | "random">,
        request?: ProofRequest,
    ): Promise<string>;
    /** Read a proof's header and claims, refusing any other serialization, type or algorithm. */
    static read(proof: string): Proof;
    /** Decide whether a bearer token is a key proof by its declared type. */
    static is(token: string): boolean;
    /** Verify the proof with its signing key. */
    async verify(
        key: PublicKey,
        subject: string,
        now: number,
        crypto: Crypto,
        request?: ProofRequest,
    ): Promise<void>;
}
```

### Tokens

`Jws`, `Jwe`, `Jwt` and `Jwks` follow jose, and `Jwks.remote` caches a fetched key set.

```ts
import { BunEnvironment } from "@destack/environment/bun";
import { Jwks, Jwt } from "@destack/identity";

/** Verify a machine's token for the relay, returning its subject. */
export async function verifyMachine(token: string, keysUrl: URL): Promise<string | undefined> {
    // fetch the issuer's key set
    const environment = BunEnvironment.system;
    const options = { fetch, maxAge: 600_000, cooldown: 30_000, timeout: 5000 };
    const keys = Jwks.remote(keysUrl, options, environment);

    // verify the signature, the audience and the time
    const { claims } = await Jwt.verify(
        token,
        keys,
        { algorithms: ["ES256"], audience: "relay", now: environment.clock.now() },
        environment.crypto,
    );

    return claims.sub;
}
```

Tokens take the algorithms `"ES256"`, `"ES384"`, `"EdDSA"`, `"Ed25519"`, `"RS256"` and `"HS256"`.
`Jws` signs and reads compact JWS, and `Jwe` encrypts compact JWE with `A256GCMKW` or `ECDH-ES+A256KW`.

```ts excerpt src/jose/jwt.ts
export const Jwt = {
    /** Sign claims under a protected header with a key. */
    sign(
        claims: JwtClaims,
        header: JwsHeader & { readonly alg: JwsAlgorithm },
        key: JwsKey,
        crypto: Crypto,
    ): Promise<string>;
    /** Verify a JWT's signature and claims at a time. */
    async verify(
        token: string,
        keys: JwsKey | KeyLookup,
        options: JwtOptions,
        crypto: Crypto,
    ): Promise<VerifiedJwt>;
}
```

`Jwks` finds a token's keys in a local or a fetched key set.

```ts excerpt src/jose/jwks.ts
export const Jwks = {
    /** Find keys in a set by the header's key identifier and algorithm, importing each key once. */
    local(set: JwkSet, crypto: Crypto): KeyLookup;
    /** Find keys in a set fetched from a URL, cached on a clock. */
    remote(
        url: URL,
        options: RemoteJwksOptions,
        environment: { readonly clock: Clock; readonly crypto: Crypto },
    ): KeyLookup;
}
```

`Jwt.verify` checks the claims against its options.

```ts excerpt src/jose/jwt.ts
/** How a JWT verifies (RFC 7519 7.2, RFC 8725 3). */
export interface JwtOptions {
    /** The algorithms its signature may use. */
    readonly algorithms: readonly JwsAlgorithm[];
    /** The time of the check, in Unix milliseconds. */
    readonly now: number;
    /** The issuers it may come from. */
    readonly issuer?: string | readonly string[];
    /** The audiences, one of which it must name. */
    readonly audience?: string | readonly string[];
    /** The subject it must name. */
    readonly subject?: string;
    /** The type its header must declare. */
    readonly typ?: string;
    /** The claims it must have. */
    readonly requiredClaims?: readonly string[];
    /** The longest age since its issue time, in seconds. */
    readonly maxTokenAge?: number;
    /** The seconds its times may be off by. */
    readonly clockTolerance?: number;
}
```

### AWS

`@destack/identity/aws` stores root keys under an AWS KMS key, and signs AWS requests.

```ts
import { BunEnvironment } from "@destack/environment/bun";
import { Envelope } from "@destack/identity/aws";

// keep a machine's root keys in the clear, for a local run
const environment = BunEnvironment.system;
const envelope = new Envelope(
    { kind: "local" },
    Envelope.machine("laptop"),
    undefined,
    environment,
);
export const keyring = await envelope.keyring(await envelope.generate(environment), environment);
```

An `"aws-kms"` envelope takes the key's `region` and `keyId`.

| Noun        | What it does                                                                                    |
| ----------- | ----------------------------------------------------------------------------------------------- |
| `Envelope`  | generates, encrypts and opens a keyring's text, in the clear for `"local"` or under `"aws-kms"` |
| `AwsKms`    | calls KMS's `"Encrypt"` and `"Decrypt"` actions with an encryption context                      |
| `AwsSigner` | signs and presigns requests with Signature Version 4                                            |

## Comparison

### jose

`Jws`, `Jwe`, `Jwt` and `Jwks` follow jose, with functions on WebCrypto keys.

| jose                                      | `@destack/identity`                        | Difference                    |
| ----------------------------------------- | ------------------------------------------ | ----------------------------- |
| `new SignJWT(claims).sign(key)`           | `Jwt.sign(claims, header, key, crypto)`    | one call, WebCrypto passed in |
| `jwtVerify(token, keys, options)`         | `Jwt.verify(token, keys, options, crypto)` | `now` required                |
| `createLocalJWKSet`, `createRemoteJWKSet` | `Jwks.local`, `Jwks.remote`                | fetch and cache times given   |
| `compactDecrypt`, `CompactEncrypt`        | `Jwe.decrypt`, `Jwe.encrypt`               | two key management algorithms |

### AWS KMS

Root keys, encryption contexts and derived keys follow AWS KMS, in the process itself.
A keyring derives a process's other secrets by label.

| AWS KMS                         | `@destack/identity`             | Difference                         |
| ------------------------------- | ------------------------------- | ---------------------------------- |
| `Encrypt`, `Decrypt`            | `encrypt`, `decrypt`            | local, as compact JWE              |
| encryption context              | `Label`                         | encoded like MLS labels            |
| key rotation                    | `LocalKeyring.rotate`, `retire` | old versions decrypt until retired |
| `DeriveSharedSecret`, data keys | `derive`, `derivePrivateKey`    | HKDF under a label, without a call |
