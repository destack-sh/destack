import * as schema from "../validate/index.ts";
import { canonicalize } from "../json/json.ts";

/** The format of a SHA-256 digest: 64 lowercase hexadecimal digits. */
const DIGEST_FORMAT = /^[0-9a-f]{64}$/u;

/** The schema of a SHA-256 digest as lowercase hexadecimal. */
const digestSchema = schema.string().regex(DIGEST_FORMAT).brand<"Digest">();

/** The 64-bit FNV-1a offset basis. */
const FNV_OFFSET = 0xcbf29ce484222325n;

/** The 64-bit FNV-1a prime. */
const FNV_PRIME = 0x100000001b3n;

/** The hashing a digest runs on: WebCrypto's, taking a stream of chunks as Deno's does. */
export interface DigestCrypto {
    /** Hash bytes, or a stream of chunks, with an algorithm. */
    readonly digest: (
        algorithm: "SHA-256",
        data: Uint8Array<ArrayBuffer> | AsyncIterable<Uint8Array>,
    ) => Promise<ArrayBuffer>;
}

/** A SHA-256 digest as lowercase hexadecimal. */
export type Digest = schema.Infer<typeof digestSchema>;

/** A SHA-256 digest as lowercase hexadecimal. */
export const Digest = Object.assign(digestSchema, {
    /** Hash bytes, a stream of chunks, or the UTF-8 bytes of text. */
    async of(
        content: string | Uint8Array<ArrayBuffer> | AsyncIterable<Uint8Array>,
        crypto: DigestCrypto,
    ): Promise<Digest> {
        const data = typeof content === "string" ? new TextEncoder().encode(content) : content;
        const digest = await crypto.digest("SHA-256", data);

        // oxlint-disable-next-line typescript/consistent-type-assertions, typescript/no-unsafe-type-assertion -- a SHA-256 hash is 64 hexadecimal digits
        return new Uint8Array(digest).toHex() as Digest;
    },

    /** Report whether text has a digest's format. */
    is(value: string): value is Digest {
        return DIGEST_FORMAT.test(value);
    },

    /** Hash a JSON value's canonical form. */
    json(value: unknown, crypto: DigestCrypto): Promise<Digest> {
        return Digest.of(canonicalize(value), crypto);
    },

    /** Name a JSON value by the FNV-1a hash of its canonical form, as 16 hexadecimal digits. */
    name(value: unknown): string {
        let hash = FNV_OFFSET;
        for (const byte of new TextEncoder().encode(canonicalize(value))) {
            hash = BigInt.asUintN(64, (hash ^ BigInt(byte)) * FNV_PRIME);
        }

        return hash.toString(16).padStart(16, "0");
    },
});
