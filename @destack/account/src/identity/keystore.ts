import { eq, type Select } from "@destack/db";
import { AesColumnCipher, type DatabaseConnection } from "@destack/db/database";
import type { IdentityRegistry } from "./registry.ts";
import { identityKey, type SigningKey } from "./key.ts";
import { Identity } from "./identity.ts";
import {
    type Ciphertext,
    Derivation,
    type Deriver,
    IdentityOperation,
    type Keyring,
    type Label,
    LocalKeyring,
    Jwt,
    type JwtClaims,
    MAX_SIGNING_KEYS,
    PublicKey,
} from "@destack/identity";
import { TokenIssuer } from "@destack/access/token";
import type { Fetch } from "@destack/object";
import { present, type Digest } from "@destack/schema";
import { Scope, type Subject } from "@destack/sync";
import type { Rewrapper } from "@destack/resource";
import type { Environment } from "@destack/environment";
import { TelemetryScope } from "@destack/telemetry";
import { AccountError } from "../error/error.ts";

/** How long a verifier caches a key set before reading it again: 10 minutes, a JWKS cache's age. */
export const KEY_SET_MILLISECONDS = 10 * 60_000;

/** The algorithm of identity keys: ECDSA over P-256. */
const ALGORITHM = { name: "ECDSA", namedCurve: "P-256" } as const;

/** The label binding an encrypted identity secret to its use and subject. */
const LABEL = "@destack/account/identity-key";

/** The bytes of an identity's root secret: 256 bits, the HKDF-SHA256 output length. */
const ROOT_BYTES = 32;

/** The clock, WebCrypto and randomness a keystore works with, and the telemetry tracing it. */
export type KeystoreEnvironment = Pick<Environment, "clock" | "crypto" | "random" | "telemetry">;

/** The uses of an identity's secrets: its private keys and its root. */
type KeyUse = "signing" | "rotation" | "root";

/** One row of the identity keys a process stores. */
type IdentityKey = Select<typeof identityKey>;

/** The keys of the identities a process stores: its spaces' or the universe's. */
export class IdentityKeystore {
    /** The process's keyring encrypting the identities' secrets. */
    readonly keyring: Keyring;
    /** The universe's registry publishing each identity. */
    readonly registry: IdentityRegistry;
    /** The sealing of the keys to the machine a space moves to. */
    readonly rewrap: Rewrapper<typeof identityKey, IdentityKey>;
    /** The clock tokens are signed by, and the WebCrypto and randomness keys come from. */
    readonly environment: KeystoreEnvironment;
    /** The decrypted signing keys, non-extractable, by subject and thumbprint. */
    readonly #signers = new Map<string, Promise<CryptoKey>>();
    /** The derivations of the identities' decrypted root secrets, non-extractable, by subject. */
    readonly #roots = new Map<string, Promise<Deriver>>();
    /** The keystore's spans and durations. */
    readonly #scope: TelemetryScope;

    /** Store identities' keys under a keyring, publishing the identities in a registry. */
    constructor(keyring: Keyring, registry: IdentityRegistry, environment: KeystoreEnvironment) {
        // store the keyring, registry and environment, and seal keys with them
        this.keyring = keyring;
        this.registry = registry;
        this.environment = environment;
        this.#scope = TelemetryScope.of(import.meta.destack.package, environment.telemetry);
        this.rewrap = {
            table: identityKey,
            seal: (row, recipient) =>
                rewrite(row, (use, ciphertext) =>
                    this.#decrypt(row.scope, use, ciphertext, (bytes) =>
                        recipient.seal(bytes, context(row.scope, use)),
                    ),
                ),
            open: (row, recipient) =>
                rewrite(row, async (use, sealed) =>
                    this.#encrypt(
                        row.scope,
                        use,
                        await recipient.open(sealed, context(row.scope, use)),
                    ),
                ),
        };
    }

    /** Open the universe's keystore over its database, starting the universe's identity once. */
    static async universe(
        keyring: Keyring,
        database: DatabaseConnection,
        registry: IdentityRegistry,
        environment: KeystoreEnvironment,
    ): Promise<IdentityKeystore> {
        // publish identities in the universe's registry
        const keystore = new IdentityKeystore(keyring, registry, environment);

        // start the universe's identity
        await keystore.start(database, Scope.universe.id);

        return keystore;
    }

    /** Start an identity with this process's keys, unless it started before. */
    async start(database: DatabaseConnection, subject: string): Promise<void> {
        // generate the keys on the first start
        const row =
            (await this.#find(database, subject)) ?? (await this.#generate(database, subject));
        if (row.isStarted) {
            return;
        }

        // publish the identity in its span
        const attributes = { "destack.identity.subject": subject };
        await this.#scope.span("destack.keystore.start", attributes, () =>
            this.#start(database, row),
        );
    }

    /** Generate and store an identity's signing key, rotation key and root secret. */
    async #generate(database: DatabaseConnection, subject: string): Promise<IdentityKey> {
        // generate the keys and the root secret
        const signing = await this.#generateSigningKey(subject);
        const rotation = await this.environment.crypto.generateKeyPair(ALGORITHM, true, [
            "sign",
            "verify",
        ]);
        const row = {
            scope: subject,
            signingKeys: [signing],
            rotation: await this.#encryptKey(subject, "rotation", rotation.privateKey),
            rotationKey: await PublicKey.of(rotation.publicKey, this.environment.crypto),
            root: await this.#encrypt(subject, "root", this.environment.random.bytes(ROOT_BYTES)),
        };

        // store them unless another start stored its own first
        await database.insert(identityKey).values(row).onConflictDoNothing();

        return this.#require(database, subject);
    }

    /** Publish an identity's first operation, unless the registry has it. */
    async #start(database: DatabaseConnection, row: IdentityKey): Promise<void> {
        // publish the first operation, signed with the rotation key
        const { scope: subject, signingKeys, rotationKey } = row;
        const { crypto } = this.environment;
        const identity = await this.registry.find(subject);
        if (identity === undefined) {
            const operation = await IdentityOperation.sign(
                {
                    subject,
                    previous: null,
                    signingKeys: signingKeys.map((key) => key.publicKey),
                    rotationKeys: [rotationKey],
                },
                await this.#privateKey(subject, "rotation", row.rotation),
                crypto,
            );
            await this.registry.start(operation);
        }
        // refuse an identity with other rotation keys
        else {
            const stored = await PublicKey.thumbprint(rotationKey, crypto);
            const thumbprints = await Promise.all(
                identity.rotationKeys.map((key) => PublicKey.thumbprint(key, crypto)),
            );
            if (!thumbprints.includes(stored)) {
                throw AccountError.of(
                    "IDENTITY_INVALID",
                    `identity of '${subject}' is invalid: started with other keys`,
                );
            }
        }

        // store that the identity started
        await database
            .update(identityKey)
            .set({ isStarted: true })
            .where(eq(identityKey.scope, subject));
    }

    /** Forget an identity's keys. */
    async forget(database: DatabaseConnection, subject: string): Promise<void> {
        // delete the keys and forget what was decrypted of them
        await database.delete(identityKey).where(eq(identityKey.scope, subject));
        this.#roots.delete(subject);
        this.#forgetSigners(subject);
    }

    /** Act as a subject whose identity's keys this process stores, calling out as it. */
    identityOf(
        database: DatabaseConnection,
        subject: Subject,
        network: {
            readonly issuer: string;
            readonly send: Fetch;
            readonly environment: Environment;
        },
    ): Identity {
        return new Identity(this, database, subject, network);
    }

    /** Issue tokens as a space this machine stores keys of, signed with its active signing key. */
    issuer(database: DatabaseConnection, space: string): TokenIssuer {
        return new TokenIssuer({
            authority: { kind: "space", space },
            issuer: space,
            sign: (claims, header) => this.sign(database, space, claims, header),
        });
    }

    /** Sign a token's claims with the active signing key of an identity this process stores. */
    sign(
        database: DatabaseConnection,
        subject: string,
        claims: JwtClaims,
        header?: { readonly typ?: string; readonly cty?: string },
    ): Promise<string> {
        return this.#scope.span(
            "destack.keystore.sign",
            { "destack.identity.subject": subject },
            async () => {
                // sign with the active key, identified by its thumbprint
                const { crypto } = this.environment;
                const active = this.#active((await this.#require(database, subject)).signingKeys);
                const kid = await PublicKey.thumbprint(active.publicKey, crypto);
                const signer = await this.#signer(subject, kid, active.privateKey);

                return Jwt.sign(
                    claims,
                    { typ: "JWT", ...header, alg: "ES256", kid },
                    signer,
                    crypto,
                );
            },
        );
    }

    /** Report whether this process has an identity's keys. */
    async hasKeys(database: DatabaseConnection, subject: string): Promise<boolean> {
        return (await this.#find(database, subject)) !== undefined;
    }

    /** Derive an identity's secrets and private keys from its root secret under labels. */
    async deriver(database: DatabaseConnection, subject: string): Promise<Deriver | undefined> {
        // refuse an identity whose keys this process no longer stores, as after a move
        const row = await this.#find(database, subject);
        if (row === undefined) {
            this.#roots.delete(subject);

            return undefined;
        }

        // reuse the root decrypted before, else decrypt it once and forget a failed decryption
        const root = this.#roots.get(subject);
        if (root !== undefined) {
            return root;
        }
        const decrypting = this.#decryptRoot(subject, row.root);
        this.#roots.set(subject, decrypting);
        decrypting.catch(() => this.#roots.delete(subject));

        return decrypting;
    }

    /** Key a database's sensitive columns with the column key its scope's identity root derives. */
    async key(database: DatabaseConnection, subject: string): Promise<void> {
        // skip a database opened with a key, as its identity's root derives it alike
        if (database.state.cipher !== undefined) {
            return;
        }

        // derive the column key from the root of the identity this process stores
        const root = present(await this.deriver(database, subject), `the keys of ${subject}`);
        database.key(await AesColumnCipher.derive(root, database.state.environment.random));
    }

    /** Rotate an identity's signing keys, and return the published operation's digest. */
    rotate(
        database: DatabaseConnection,
        subject: string,
        owners?: readonly PublicKey[],
    ): Promise<Digest> {
        const attributes = { "destack.identity.subject": subject };

        return this.#scope.span("destack.keystore.rotate", attributes, () =>
            this.#rotate(database, subject, owners),
        );
    }

    /** Publish a next signing key before the stored ones, then store them. */
    async #rotate(
        database: DatabaseConnection,
        subject: string,
        owners: readonly PublicKey[] | undefined,
    ): Promise<Digest> {
        // read the identity the operation follows
        const row = await this.#require(database, subject);
        const identity = await this.#identity(subject);

        // publish a next signing key before the stored ones, signed with this process's rotation key
        const generated = await this.#generateSigningKey(subject);
        const signingKeys = [generated, ...row.signingKeys].slice(0, MAX_SIGNING_KEYS);
        const operation = await IdentityOperation.sign(
            {
                subject,
                previous: identity.digest,
                signingKeys: signingKeys.map((key) => key.publicKey),
                rotationKeys:
                    owners === undefined ? identity.rotationKeys : [...owners, row.rotationKey],
            },
            await this.#privateKey(subject, "rotation", row.rotation),
            this.environment.crypto,
        );
        await this.registry.extend(operation);

        // store the published keys
        await database
            .update(identityKey)
            .set({ signingKeys })
            .where(eq(identityKey.scope, subject));

        return IdentityOperation.digest(operation, this.environment.crypto);
    }

    /** Replace every key of an identity this process stores. */
    rekey(database: DatabaseConnection, subject: string): Promise<Digest> {
        const attributes = { "destack.identity.subject": subject };

        return this.#scope.span("destack.keystore.rekey", attributes, () =>
            this.#rekey(database, subject),
        );
    }

    /** Publish a fresh signing and rotation key signed with the replaced one, then store them. */
    async #rekey(database: DatabaseConnection, subject: string): Promise<Digest> {
        // read the identity the operation follows
        const row = await this.#require(database, subject);
        const identity = await this.#identity(subject);
        const replaced = await PublicKey.thumbprint(row.rotationKey, this.environment.crypto);

        // publish a fresh signing key alone and this process's fresh rotation key, signed with the replaced one
        const signing = await this.#generateSigningKey(subject);
        const rotation = await this.environment.crypto.generateKeyPair(ALGORITHM, true, [
            "sign",
            "verify",
        ]);
        const rotationKey = await PublicKey.of(rotation.publicKey, this.environment.crypto);
        const rotationKeys = await Promise.all(
            identity.rotationKeys.map(async (key) =>
                (await PublicKey.thumbprint(key, this.environment.crypto)) === replaced
                    ? rotationKey
                    : key,
            ),
        );
        const operation = await IdentityOperation.sign(
            {
                subject,
                previous: identity.digest,
                signingKeys: [signing.publicKey],
                rotationKeys,
            },
            await this.#privateKey(subject, "rotation", row.rotation),
            this.environment.crypto,
        );
        await this.registry.extend(operation);

        // store the fresh keys and forget what was decrypted of the replaced ones
        const encrypted = await this.#encryptKey(subject, "rotation", rotation.privateKey);
        await database
            .update(identityKey)
            .set({ signingKeys: [signing], rotation: encrypted, rotationKey })
            .where(eq(identityKey.scope, subject));
        this.#forgetSigners(subject);

        return IdentityOperation.digest(operation, this.environment.crypto);
    }

    /** Encrypt every secret of a root key version under the keyring's active version. */
    reencrypt(database: DatabaseConnection, version: number): Promise<number> {
        return this.#scope.span("destack.keystore.reencrypt", {}, () =>
            this.#reencrypt(database, version),
        );
    }

    /** Decrypt and encrypt again the secrets of each identity with one under the version. */
    async #reencrypt(database: DatabaseConnection, version: number): Promise<number> {
        // read the identities with a secret under the version
        const rows = await database.select().from(identityKey);
        const isStale = (ciphertext: Ciphertext) => LocalKeyring.version(ciphertext) === version;
        const stale = rows.filter(
            (row) =>
                isStale(row.rotation) ||
                isStale(row.root) ||
                row.signingKeys.some((key) => isStale(key.privateKey)),
        );

        // encrypt each of their secrets under the active version
        for (const row of stale) {
            const { signingKeys, rotation, root } = await rewrite(row, async (use, ciphertext) =>
                this.#encrypt(
                    row.scope,
                    use,
                    await this.keyring.decrypt(ciphertext, context(row.scope, use)),
                ),
            );
            await database
                .update(identityKey)
                .set({ signingKeys, rotation, root })
                .where(eq(identityKey.scope, row.scope));
        }

        return stale.length;
    }

    /** Generate a signing key with its private half encrypted under the keyring, published now. */
    async #generateSigningKey(subject: string): Promise<SigningKey> {
        const pair = await this.environment.crypto.generateKeyPair(ALGORITHM, true, [
            "sign",
            "verify",
        ]);

        return {
            publicKey: await PublicKey.of(pair.publicKey, this.environment.crypto),
            privateKey: await this.#encryptKey(subject, "signing", pair.privateKey),
            publishedAt: this.environment.clock.now(),
        };
    }

    /** Encrypt a private key under the keyring as PKCS #8 bytes, bound to its identity and use. */
    async #encryptKey(subject: string, use: KeyUse, key: CryptoKey): Promise<Ciphertext> {
        return this.#encrypt(
            subject,
            use,
            new Uint8Array(await this.environment.crypto.exportKey("pkcs8", key)),
        );
    }

    /** Encrypt a secret's bytes under the keyring, bound to its identity and use. */
    async #encrypt(
        subject: string,
        use: KeyUse,
        bytes: Uint8Array<ArrayBuffer>,
    ): Promise<Ciphertext> {
        try {
            return await this.keyring.encrypt(bytes, context(subject, use));
        } finally {
            bytes.fill(0);
        }
    }

    /** Forget the signing keys decrypted for an identity. */
    #forgetSigners(subject: string): void {
        for (const name of this.#signers.keys()) {
            if (name.startsWith(`${subject}\0`)) {
                this.#signers.delete(name);
            }
        }
    }

    /** Choose the signing key that signs now. */
    #active(signingKeys: readonly SigningKey[]): SigningKey {
        // take the newest key published past the verifiers' key set age, else the oldest
        const now = this.environment.clock.now();
        const active =
            signingKeys.find((key) => key.publishedAt + KEY_SET_MILLISECONDS <= now) ??
            signingKeys.at(-1);
        if (active === undefined) {
            throw AccountError.of("SIGNING_KEY_BROKEN", "signing key is missing");
        }

        return active;
    }

    /** Read the keys this process stores for an identity, refusing one it stores none of. */
    async #require(database: DatabaseConnection, subject: string): Promise<IdentityKey> {
        const row = await this.#find(database, subject);
        if (row === undefined) {
            throw AccountError.of(
                "LOCAL_KEYS_NOT_FOUND",
                `keys for '${subject}' in this process not found`,
            );
        }

        return row;
    }

    /** Read the keys this process stores for an identity, absent for one it stores none of. */
    async #find(database: DatabaseConnection, subject: string): Promise<IdentityKey | undefined> {
        const [row] = await database
            .select()
            .from(identityKey)
            .where(eq(identityKey.scope, subject));

        return row;
    }

    /** Read the decrypted signing key of a thumbprint once, as a non-extractable key that signs. */
    #signer(subject: string, kid: string, privateKey: Ciphertext): Promise<CryptoKey> {
        // reuse the key decrypted before
        const name = `${subject}\0${kid}`;
        const signer = this.#signers.get(name);
        if (signer !== undefined) {
            return signer;
        }

        // decrypt it and forget a failed decryption
        const decrypting = this.#privateKey(subject, "signing", privateKey);
        this.#signers.set(name, decrypting);
        decrypting.catch(() => this.#signers.delete(name));

        return decrypting;
    }

    /** Decrypt a private key under the keyring as a non-extractable key that signs. */
    #privateKey(subject: string, use: KeyUse, ciphertext: Ciphertext): Promise<CryptoKey> {
        return this.#decrypt(subject, use, ciphertext, (bytes) =>
            this.environment.crypto.importKey("pkcs8", bytes, ALGORITHM, false, ["sign"]),
        );
    }

    /** Decrypt a secret under the keyring, read its bytes and zero them. */
    async #decrypt<Value>(
        subject: string,
        use: KeyUse,
        ciphertext: Ciphertext,
        read: (bytes: Uint8Array<ArrayBuffer>) => Promise<Value>,
    ): Promise<Value> {
        const bytes = await this.keyring.decrypt(ciphertext, context(subject, use));
        try {
            return await read(bytes);
        } finally {
            bytes.fill(0);
        }
    }

    /** Decrypt an identity's root secret as a non-extractable key that derives. */
    #decryptRoot(subject: string, ciphertext: Ciphertext): Promise<Deriver> {
        return this.#decrypt(subject, "root", ciphertext, async (bytes) =>
            Derivation.of(
                await Derivation.root(bytes, this.environment.crypto),
                this.environment.crypto,
            ),
        );
    }

    /** Read an identity's current state in the registry, refusing one without an identity. */
    async #identity(subject: string) {
        const identity = await this.registry.find(subject);
        if (identity === undefined) {
            throw AccountError.of("IDENTITY_NOT_FOUND", `identity of '${subject}' not found`);
        }

        return identity;
    }
}

/** Rewrite every secret of a row: its signing keys, its rotation key and its root. */
async function rewrite(
    row: IdentityKey,
    transform: (use: KeyUse, ciphertext: Ciphertext) => Promise<Ciphertext>,
): Promise<IdentityKey> {
    return {
        ...row,
        signingKeys: await Promise.all(
            row.signingKeys.map(async (key) => ({
                ...key,
                privateKey: await transform("signing", key.privateKey),
            })),
        ),
        rotation: await transform("rotation", row.rotation),
        root: await transform("root", row.root),
    };
}

/** Label the encryption of an identity secret by its use and subject. */
function context(subject: string, use: KeyUse): Label {
    return { label: LABEL, context: `${use} ${subject}` };
}
