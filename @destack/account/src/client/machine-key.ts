import type { Fetch, OmitEach } from "@destack/object";
import type { Environment } from "@destack/environment";
import { Scope, type Subject, SyncError } from "@destack/sync";
import { type Identifier, nth, schema, Uuid } from "@destack/schema";
import type { ObjectClient, ObjectsOf } from "@destack/object/client";
import { Machine, machine } from "../object/index.ts";
import accountPackage from "../package.ts";
import {
    Jwt,
    Keychain,
    KeyPair,
    type Keyring,
    MemoryKeychain,
    Proof,
    PublicKey,
} from "@destack/identity";
import { Assertion } from "@destack/access/token";
import { principal } from "@destack/access";
import { REQUEST_OBJECT_TYPE, SECOND_MILLISECONDS } from "../authentication/token.ts";
import { AccountError } from "../error/error.ts";
import { IssuerCredential, type Signer } from "./credential.ts";

/** The label a managed machine's key derives from its process's keyring under. */
const MACHINE_KEY_LABEL = { label: "@destack/account/machine-key", context: "" } as const;

/** How long a request object a machine signs lives: a minute, one push and its retries. */
const REQUEST_SECONDS = 60;

/** What a machine enrolls with beside its key: the shared fields and those of its kind. */
export type Enrollment = OmitEach<
    Parameters<ObjectClient<ObjectsOf<typeof accountPackage>>["machine"]["enroll"]>[0],
    "id" | "publicKey" | "proof"
>;

/** A machine's key in its keychain: it proves and enrolls the machine and signs its assertions. */
export class MachineKey implements Signer {
    /** The machine's identifier. */
    readonly machineId: Identifier<"machine">;
    /** The keychain storing the private key. */
    readonly #keys: Keychain;
    /** The key pair once loaded or generated. */
    #pair: KeyPair | undefined;
    /** The machine's tokens each issuer granted, by issuer. */
    readonly #credentials = new Map<string, IssuerCredential>();
    /** The environment proofs are signed and tokens refreshed at, and requests drawn from. */
    readonly #environment: Environment;

    /** Prove a machine's identity with the key in its keychain, in an environment. */
    constructor(machineId: Identifier<"machine">, keys: Keychain, environment: Environment) {
        this.machineId = machineId;
        this.#keys = keys;
        this.#environment = environment;
    }

    /** The machine. */
    get subject(): Subject {
        return principal.machine.reference(Scope.universe.id, this.machineId);
    }

    /** Read the machine's tokens as an issuer grants them for its assertions. */
    at(issuer: string, fetch: Fetch): IssuerCredential {
        // reuse the issuer's credential, else open one
        const found = this.#credentials.get(issuer);
        if (found !== undefined) {
            return found;
        }
        const credential = new IssuerCredential(this, issuer, fetch, this.#environment);
        this.#credentials.set(issuer, credential);

        return credential;
    }

    /** Generate and store a declared machine's key pair, its public half with a proof. */
    async generate(): Promise<{ publicKey: PublicKey; proof: string }> {
        // replace the stored pair and prove possession of the pair stored
        const stored = await this.#keys.load(this.machineId);
        const pair = await this.#replace(stored, await KeyPair.generate(this.#environment.crypto));

        return { publicKey: pair.publicKey, proof: await this.prove() };
    }

    /** Prove a machine's identity with a key derived from a keyring. */
    static async derive(
        machineId: Identifier<"machine">,
        keyring: Pick<Keyring, "derivePrivateKey">,
        environment: Environment,
    ): Promise<MachineKey> {
        const keychain = new MemoryKeychain();
        await MachineKey.save(machineId, keyring, keychain);

        return new MachineKey(machineId, keychain, environment);
    }

    /** Save the key a keyring derives for a machine in a keychain. */
    static async save(
        machineId: Identifier<"machine">,
        keyring: Pick<Keyring, "derivePrivateKey">,
        keys: Keychain,
    ): Promise<void> {
        await keys.save(
            machineId,
            JSON.stringify(await keyring.derivePrivateKey(MACHINE_KEY_LABEL)),
        );
    }

    /** Tell whether an issuer takes the stored key, as ACME's onlyReturnExisting does. */
    async isActive(issuer: string, fetch: Fetch): Promise<boolean> {
        // stand nowhere without a stored key
        if ((await this.#keys.load(this.machineId)) === undefined) {
            return false;
        }

        // ask the issuer for a token
        try {
            await this.at(issuer, fetch).token(accountPackage.id, {});

            return true;
        } catch (error) {
            if (SyncError.is(error, "FOLLOWER_UNAUTHENTICATED")) {
                return false;
            }
            throw error;
        }
    }

    /** Enroll this machine with a new key through a client the approving user signed in. */
    async enroll(
        client: ObjectClient<ObjectsOf<typeof accountPackage>>,
        enrollment: Enrollment,
    ): Promise<Machine> {
        // enroll a new pair
        const stored = await this.#keys.load(this.machineId);
        const generated = await KeyPair.generate(this.#environment.crypto);
        const { pair } = generated;
        const row = await client.machine.enroll({
            ...enrollment,
            id: this.machineId,
            publicKey: pair.publicKey,
            proof: await this.#proof(pair),
        });

        // store the enrolled pair
        await this.#replace(stored, generated);

        return Machine.of(row);
    }

    /** Register a new key through a client signed with the current key. */
    async rotate(
        client: ObjectClient<ObjectsOf<typeof accountPackage>>,
        accountId: string,
    ): Promise<void> {
        // rotate under the key's lock while the stored key is still the one seen
        const seen = await this.#keys.load(this.machineId);
        {
            await using _held = await this.#keys.lock(this.machineId);
            if ((await this.#keys.load(this.machineId)) === seen) {
                await this.#rotate(client, accountId);
            }
        }

        // reload the stored key and forget the tokens granted for the replaced one
        this.#pair = undefined;
        this.#clear();
    }

    /** Read the public half of this machine's key. */
    async key(): Promise<PublicKey> {
        return (await this.#load()).publicKey;
    }

    /** Sign a proof for this machine now that it has its key. */
    async prove(): Promise<string> {
        return this.#proof(await this.#load());
    }

    /** Sign an assertion of this machine for a token endpoint now (RFC 7523). */
    async assert(endpoint: string): Promise<string> {
        const pair = await this.#load();
        const key = {
            id: await PublicKey.thumbprint(pair.publicKey, this.#environment.crypto),
            subject: this.subject,
            publicKey: pair.publicKey,
        };

        return Assertion.sign(
            pair.privateKey,
            key,
            endpoint,
            this.#environment.clock.now(),
            this.#environment,
        );
    }

    /** Sign a request object of this machine for an issuer's authorization endpoint (RFC 9101). */
    async request(issuer: string, parameters: Readonly<Record<string, unknown>>): Promise<string> {
        // state the parameters as this machine, living as an assertion does
        const { privateKey, publicKey } = await this.#load();
        const { clock, crypto, random } = this.#environment;
        const issuedAt = Math.floor(clock.now() / SECOND_MILLISECONDS);
        const claims = {
            ...parameters,
            iss: this.machineId,
            sub: this.machineId,
            aud: issuer,
            iat: issuedAt,
            exp: issuedAt + REQUEST_SECONDS,
            jti: Uuid.v4(random),
        };

        // sign the claims with the key
        const header = {
            alg: nth(PublicKey.algorithms(publicKey), 0),
            typ: REQUEST_OBJECT_TYPE,
            kid: await PublicKey.thumbprint(publicKey, crypto),
        };

        return Jwt.sign(claims, header, privateKey, crypto);
    }

    /** Forget the machine's private key. */
    async forget(): Promise<void> {
        await this.#keys.remove(this.machineId);
        this.#pair = undefined;
        this.#clear();
    }

    /** Forget the tokens the issuers granted the replaced or forgotten key. */
    #clear(): void {
        for (const credential of this.#credentials.values()) {
            credential.clear();
        }
    }

    /** Store a generated pair in place of the key read before. */
    async #replace(
        stored: string | undefined,
        generated: { readonly pair: KeyPair; readonly secret: string },
    ): Promise<KeyPair> {
        // store the generated pair or the key another writer stored meanwhile
        const current = await Keychain.update(this.#keys, this.machineId, (key) =>
            key === stored || key === undefined ? generated.secret : key,
        );
        if (current === generated.secret) {
            this.#pair = generated.pair;

            return generated.pair;
        }

        // adopt the key the other writer stored
        this.#pair = await KeyPair.read(current, this.#environment.crypto);

        return this.#pair;
    }

    /** Register a new key through a client signed with the current one, then store it. */
    async #rotate(
        client: ObjectClient<ObjectsOf<typeof accountPackage>>,
        accountId: string,
    ): Promise<void> {
        // generate a new pair beside the stored one
        const stored = await this.#keys.load(this.machineId);
        const generated = await KeyPair.generate(this.#environment.crypto);
        const { pair } = generated;

        // register the new pair with a proof by its private half
        await client.key.create({
            scope: schema.identifier("account").parse(accountId),
            parent: { ...machine.typeReference, id: this.machineId },
            publicKey: pair.publicKey,
            proof: await this.#proof(pair),
        });

        // store the new pair or the one a racing writer stored
        await this.#replace(stored, generated);
    }

    /** Sign a proof of possession of a key pair for this machine now. */
    #proof(pair: KeyPair): Promise<string> {
        return Proof.sign(
            pair.privateKey,
            pair.publicKey,
            this.machineId,
            this.#environment.clock.now(),
            this.#environment,
        );
    }

    /** Load the stored key pair and refuse a machine without one. */
    async #load(): Promise<KeyPair> {
        // reuse the pair once loaded
        if (this.#pair !== undefined) {
            return this.#pair;
        }

        // read the private half from the store
        const stored = await this.#keys.load(this.machineId);
        if (stored === undefined) {
            throw AccountError.of("MACHINE_KEY_NOT_FOUND", "key of this machine not found");
        }
        this.#pair = await KeyPair.read(stored, this.#environment.crypto);

        return this.#pair;
    }
}
