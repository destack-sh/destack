import type { Crypto, Environment } from "@destack/environment";
import { and, desc, eq, isNotNull } from "@destack/db";
import type { DatabaseConnection } from "@destack/db/database";
import { Ciphertext, type Label } from "@destack/identity";
import { JsonValue, present, schema, Uuid } from "@destack/schema";
import type { EventKind } from "../kind/kind.ts";
import { personKey } from "./table.ts";

/** The keys sealing people's personal values, gone once a person is forgotten. */
export interface PersonalKeyring {
    /** Read a person's current key in a scope, creating one when missing. */
    readonly currentKey: (
        scope: string,
        subject: string,
        transaction?: DatabaseConnection,
    ) => Promise<{ readonly id: string; readonly key: CryptoKey }>;
    /** Read one of a person's keys, absent once the person is forgotten. */
    readonly key: (subject: string, id: string) => Promise<CryptoKey | undefined>;
    /** Forget a person's keys, erasing their personal fields in every event sealed under them. */
    readonly forget: (subject: string) => Promise<void>;
    /** The WebCrypto and randomness sealing the people's values. */
    readonly environment: Pick<Environment, "crypto" | "random">;
}

/** People's keys in a database, encrypted under its column key, for stores sharing it. */
export class DatabasePersonalKeyring implements PersonalKeyring {
    /** The database that stores the keys. */
    readonly #database: DatabaseConnection;
    /** The WebCrypto and randomness of the people's keys. */
    readonly environment: Pick<Environment, "clock" | "crypto" | "random">;

    /** Store keys in a database. */
    constructor(
        database: DatabaseConnection,
        environment: Pick<Environment, "clock" | "crypto" | "random">,
    ) {
        this.#database = database;
        this.environment = environment;
    }

    /** Read a person's newest key in a scope, creating one when missing. */
    async currentKey(
        scope: string,
        subject: string,
        transaction?: DatabaseConnection,
    ): Promise<{ readonly id: string; readonly key: CryptoKey }> {
        // reuse the newest key
        const connection =
            transaction?.state === this.#database.state ? transaction : this.#database;
        const [stored] = await connection
            .select()
            .from(personKey)
            .where(
                and(
                    eq(personKey.subject, subject),
                    eq(personKey.scope, scope),
                    isNotNull(personKey.key),
                ),
            )
            .orderBy(desc(personKey.createdAt))
            .limit(1);
        if (typeof stored?.key === "string") {
            return { id: stored.id, key: await this.#open(stored.key) };
        }

        // create a key and store it
        const id = Uuid.v7(this.environment);
        const bytes = this.environment.random.bytes(32);
        await connection.insert(personKey).values({
            subject,
            id,
            scope,
            key: bytes.toBase64(),
            createdAt: this.environment.clock.now(),
        });

        return { id, key: await importKey(bytes, this.environment.crypto) };
    }

    /** Read one of a person's keys, absent once the person is forgotten. */
    async key(subject: string, id: string): Promise<CryptoKey | undefined> {
        const [stored] = await this.#database
            .select({ key: personKey.key })
            .from(personKey)
            .where(and(eq(personKey.subject, subject), eq(personKey.id, id)));

        return typeof stored?.key === "string" ? this.#open(stored.key) : undefined;
    }

    /** Empty a person's keys, whose rows stay so that no older copy brings a key back. */
    async forget(subject: string): Promise<void> {
        await this.#database
            .update(personKey)
            .set({ key: null })
            .where(eq(personKey.subject, subject));
    }

    /** Import a stored key. */
    #open(key: string): Promise<CryptoKey> {
        return importKey(Uint8Array.fromBase64(key), this.environment.crypto);
    }
}

/** The sealing of an event's personal values and the dropping of its secrets. */
export const PersonalSeal = {
    /** Seal the data's personal values and drop its secrets. */
    async seal(
        scope: string,
        kind: EventKind,
        keys: Readonly<Record<string, unknown>>,
        data: JsonValue,
        keyring: PersonalKeyring | undefined,
        transaction?: DatabaseConnection,
    ): Promise<JsonValue> {
        // mark each personal value and drop each secret
        const subject = kind.subjectOf(keys);
        const held = new Map<object, JsonValue>();
        const marked = kind.mapSensitive(data, (value, sensitivity) => {
            if (sensitivity === "secret" || subject === undefined) {
                return undefined;
            }
            const marker = {};
            held.set(marker, value);

            return marker;
        });
        if (held.size === 0 || subject === undefined) {
            return marked;
        }

        // encrypt each personal value's JSON under the person's current key and its identifier
        const personal = required(keyring, kind);
        const { id, key } = await personal.currentKey(scope, subject, transaction);
        const sealed = new Map<object, JsonValue>();
        for (const [marker, value] of held) {
            const plain = new TextEncoder().encode(JSON.stringify(value));
            const ciphertext = await Ciphertext.encrypt(
                plain,
                key,
                { alg: "A256GCMKW", kid: id },
                valueContext(kind.key, subject),
                personal.environment,
            );
            sealed.set(marker, { $sealed: ciphertext });
        }

        return replaced(marked, sealed);
    },

    /** Open the data's sealed personal values, leaving out forgotten people's. */
    async open(
        kind: EventKind,
        keys: Readonly<Record<string, unknown>>,
        data: JsonValue,
        keyring: PersonalKeyring | undefined,
    ): Promise<JsonValue> {
        // mark each sealed personal value
        const subject = kind.subjectOf(keys);
        const held = new Map<object, Ciphertext>();
        const marked = kind.mapSensitive(data, (value, sensitivity) => {
            // return a value that is not a sealed personal one as it is
            const sealed =
                sensitivity === "personal" && JsonValue.isObject(value)
                    ? value["$sealed"]
                    : undefined;
            const parsed = Ciphertext.safeParse(sealed);
            if (!parsed.success) {
                return value;
            }
            const marker = {};
            held.set(marker, parsed.data);

            return marker;
        });
        if (held.size === 0 || subject === undefined) {
            return marked;
        }

        // decrypt each under its key, leaving it out once the key is forgotten
        const opened = new Map<object, JsonValue | undefined>();
        for (const [marker, ciphertext] of held) {
            const id = present(Ciphertext.keyId(ciphertext), "a sealed value's key");
            const personal = required(keyring, kind);
            const key = await personal.key(subject, id);
            const plain =
                key === undefined
                    ? undefined
                    : await Ciphertext.decrypt(
                          ciphertext,
                          key,
                          valueContext(kind.key, subject),
                          personal.environment.crypto,
                      );
            opened.set(
                marker,
                plain === undefined
                    ? undefined
                    : schema.json().parse(JSON.parse(new TextDecoder().decode(plain))),
            );
        }

        return replaced(marked, opened);
    },
};

/** Replace the marker objects in a JSON value by their values, leaving out those without one. */
function replaced(value: JsonValue, values: ReadonlyMap<object, JsonValue | undefined>): JsonValue {
    // replace a marker, then look into arrays and objects
    if (typeof value === "object" && value !== null && values.has(value)) {
        return values.get(value) ?? null;
    } else if (JsonValue.isArray(value)) {
        return value.map((entry) => replaced(entry, values));
    } else if (JsonValue.isObject(value)) {
        return Object.fromEntries(
            JsonValue.entries(value).flatMap(([name, entry]) =>
                isGone(entry, values) ? [] : [[name, replaced(entry, values)]],
            ),
        );
    } else {
        return value;
    }
}

/** Report whether a value is a marker without a value, which its object leaves out. */
function isGone(value: JsonValue, values: ReadonlyMap<object, JsonValue | undefined>): boolean {
    return (
        typeof value === "object" &&
        value !== null &&
        values.has(value) &&
        values.get(value) === undefined
    );
}

/** Import a person's key from its bytes. */
function importKey(bytes: Uint8Array<ArrayBuffer>, crypto: Crypto): Promise<CryptoKey> {
    return crypto.importKey("raw", bytes, { name: "AES-GCM", length: 256 }, false, [
        "encrypt",
        "decrypt",
    ]);
}

/** Label a sealed value by its kind and person. */
function valueContext(kind: string, subject: string): Label {
    return { label: "@destack/event/personal-value", context: `${kind} ${subject}` };
}

/** Require the personal keys a kind with personal fields needs. */
function required(personal: PersonalKeyring | undefined, kind: EventKind): PersonalKeyring {
    if (personal === undefined) {
        throw new TypeError(
            `event kind '${kind.key}' encrypts personal fields, so it needs personal keys`,
        );
    }

    return personal;
}
