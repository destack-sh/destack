import { gcmsiv } from "@noble/ciphers/aes.js";
import { schema } from "@destack/schema";
import type { Random } from "@destack/environment";
import type { Encryption } from "../table/column.ts";
import type { ColumnCipher } from "./encryption.ts";

/** The label the column key derives under from a database's identity root. */
const COLUMN_LABEL = { label: "@destack/db/column", context: "" } as const;

/** The version prefix of encrypted values, so a later format reads beside this one. */
const ENCRYPTED_PREFIX = "v1.";

/** The bytes of a random nonce, which AES-GCM-SIV also survives repeating (RFC 8452). */
const NONCE_BYTES = 12;

/** The values a driver takes for an encrypted column, stored as their JSON text. */
const EncryptedValue = schema.union([schema.string(), schema.number(), schema.boolean()]);

/** Encrypts a database's sensitive columns at rest with AES-GCM-SIV (RFC 8452). */
export class AesColumnCipher implements ColumnCipher {
    /** The 256-bit column key. */
    readonly #key: Uint8Array<ArrayBuffer>;
    /** The randomness the random nonces draw from. */
    readonly #random: Random;

    /** Encrypt under a 256-bit key, drawing nonces from some randomness. */
    constructor(key: Uint8Array<ArrayBuffer>, random: Random) {
        this.#key = key;
        this.#random = random;
    }

    /** Derive the column key from the identity root of the database's scope. */
    static async derive(
        root: {
            readonly derive: (label: {
                readonly label: string;
                readonly context: string;
            }) => Promise<Uint8Array<ArrayBuffer>>;
        },
        random: Random,
    ): Promise<AesColumnCipher> {
        return new AesColumnCipher(await root.derive(COLUMN_LABEL), random);
    }

    /** Encrypt a column's driver value as text bound to the column. */
    encrypt(value: unknown, column: string, encryption: Encryption): string {
        // encrypt the value's JSON under a fresh or fixed nonce and the column's context
        const plaintext = new TextEncoder().encode(JSON.stringify(EncryptedValue.parse(value)));
        const nonce =
            encryption === "randomized"
                ? this.#random.bytes(NONCE_BYTES)
                : new Uint8Array(NONCE_BYTES);
        const ciphertext = AesColumnCipher.#aead(this.#key, nonce, column).encrypt(plaintext);
        const encrypted = new Uint8Array([...nonce, ...ciphertext]);

        return `${ENCRYPTED_PREFIX}${encrypted.toBase64({ alphabet: "base64url", omitPadding: true })}`;
    }

    /** Read how a value was encrypted: a deterministic one has the nonce zero. */
    encryption(encrypted: string): Encryption {
        const nonce = AesColumnCipher.#bytes(encrypted, "a column").subarray(0, NONCE_BYTES);

        return nonce.every((byte) => byte === 0) ? "deterministic" : "randomized";
    }

    /** Read the nonce and the ciphertext of an encrypted value, requiring its format. */
    static #bytes(encrypted: string, column: string): Uint8Array {
        if (!encrypted.startsWith(ENCRYPTED_PREFIX)) {
            throw new TypeError(`${column} contains a value in an unknown encrypted format`);
        }

        return Uint8Array.fromBase64(encrypted.slice(ENCRYPTED_PREFIX.length), {
            alphabet: "base64url",
        });
    }

    /** Decrypt an encrypted column value back into its driver value. */
    decrypt(encrypted: unknown, column: string): unknown {
        // decrypt under the column's context and read the JSON
        const bytes = AesColumnCipher.#bytes(schema.string().parse(encrypted), column);
        const nonce = bytes.subarray(0, NONCE_BYTES);
        const plaintext = AesColumnCipher.#decrypt(
            this.#key,
            nonce,
            column,
            bytes.subarray(NONCE_BYTES),
        );

        return EncryptedValue.parse(JSON.parse(new TextDecoder().decode(plaintext)));
    }

    /** Decrypt a value, refusing one encrypted under another key or for another column. */
    static #decrypt(
        key: Uint8Array<ArrayBuffer>,
        nonce: Uint8Array,
        column: string,
        ciphertext: Uint8Array,
    ): Uint8Array {
        try {
            return AesColumnCipher.#aead(key, nonce, column).decrypt(ciphertext);
        } catch (error) {
            throw new TypeError(`cannot decrypt ${column} with the database key`, {
                cause: error,
            });
        }
    }

    /** Bind the cipher to a nonce and a column's context, its name. */
    static #aead(key: Uint8Array<ArrayBuffer>, nonce: Uint8Array, column: string) {
        return gcmsiv(key, nonce, new TextEncoder().encode(column));
    }
}
