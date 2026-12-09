import type { Scheduler } from "../scheduler/scheduler.ts";

/** The WebCrypto operations code runs, each settling on a worker thread outside the event loop. */
export const CRYPTO_OPERATIONS = [
    "decrypt",
    "deriveBits",
    "deriveKey",
    "digest",
    "encrypt",
    "exportKey",
    "generateKey",
    "generateKeyPair",
    "importKey",
    "sign",
    "verify",
    "wrapKey",
    "unwrapKey",
] as const;

/** The algorithm WebCrypto hashes with, such as SHA-256. */
type DigestAlgorithm = Parameters<SubtleCrypto["digest"]>[0];

/** The bytes WebCrypto reads, a buffer or a view. */
export type BufferSource = Parameters<SubtleCrypto["digest"]>[1];

/** A hash a WebCrypto key or signature names, such as SHA-256. */
export type HashAlgorithm = string | { readonly name: string };

/** A usage a WebCrypto key takes. */
export type KeyUsage = CryptoKey["usages"][number];

/** A format WebCrypto imports and exports keys in. */
export type KeyFormat = Parameters<SubtleCrypto["exportKey"]>[0];

/** A key in the JSON Web Key format (RFC 7517). */
export type JsonWebKey = Exclude<Awaited<ReturnType<SubtleCrypto["exportKey"]>>, ArrayBuffer>;

/** The parameters of a secret key's generation, WebCrypto's AES and HMAC ones. */
export type KeyAlgorithm =
    | { readonly name: "AES-CBC" | "AES-CTR" | "AES-GCM" | "AES-KW"; readonly length: number }
    | { readonly name: "HMAC"; readonly hash: HashAlgorithm; readonly length?: number };

/** The parameters of a key pair's generation, WebCrypto's curve and RSA ones. */
export type KeyPairAlgorithm =
    | { readonly name: "ECDSA" | "ECDH"; readonly namedCurve: string }
    | { readonly name: "Ed25519" | "X25519" }
    | {
          readonly name: "RSASSA-PKCS1-v1_5" | "RSA-PSS" | "RSA-OAEP";
          readonly modulusLength: number;
          readonly publicExponent: Uint8Array<ArrayBuffer>;
          readonly hash: HashAlgorithm;
      };

/** The WebCrypto operations an environment runs, generating keys and pairs as Node does. */
export type Crypto = Pick<
    SubtleCrypto,
    Exclude<(typeof CRYPTO_OPERATIONS)[number], "digest" | "generateKey" | "generateKeyPair">
> & {
    /** Generate a secret key. */
    readonly generateKey: (
        algorithm: KeyAlgorithm,
        extractable: boolean,
        usages: readonly KeyUsage[],
    ) => Promise<CryptoKey>;
    /** Generate a key pair. */
    readonly generateKeyPair: (
        algorithm: KeyPairAlgorithm,
        extractable: boolean,
        usages: readonly KeyUsage[],
    ) => Promise<CryptoKeyPair>;
    /** Hash bytes, or a stream of chunks, with an algorithm. */
    readonly digest: (
        algorithm: DigestAlgorithm,
        data: BufferSource | AsyncIterable<Uint8Array>,
    ) => Promise<ArrayBuffer>;
};

/** Hash a stream of chunks with an algorithm. */
export type StreamDigest = (
    algorithm: DigestAlgorithm,
    chunks: AsyncIterable<Uint8Array>,
) => Promise<ArrayBuffer>;

/** WebCrypto operations. */
export const Crypto = {
    /** The system's WebCrypto operations, hashing a stream once its chunks gathered. */
    get system(): Crypto {
        return Crypto.of(crypto.subtle, gather);
    },

    /** Take a WebCrypto's operations, hashing streams with a stream digest. */
    of(subtle: SubtleCrypto, digestStream: StreamDigest): Crypto {
        return {
            decrypt: subtle.decrypt.bind(subtle),
            deriveBits: subtle.deriveBits.bind(subtle),
            deriveKey: subtle.deriveKey.bind(subtle),
            encrypt: subtle.encrypt.bind(subtle),
            exportKey: subtle.exportKey.bind(subtle),
            generateKey: async (algorithm, extractable, usages) =>
                await subtle.generateKey(algorithm, extractable, [...usages]),
            generateKeyPair: async (algorithm, extractable, usages) => {
                // generate the pair, refusing a secret key
                const generated = await subtle.generateKey(algorithm, extractable, [...usages]);
                if (!("privateKey" in generated)) {
                    throw new TypeError(`algorithm '${algorithm.name}' generates no key pair`);
                }

                return generated;
            },
            importKey: subtle.importKey.bind(subtle),
            sign: subtle.sign.bind(subtle),
            verify: subtle.verify.bind(subtle),
            wrapKey: subtle.wrapKey.bind(subtle),
            unwrapKey: subtle.unwrapKey.bind(subtle),
            digest: (algorithm, data) =>
                Symbol.asyncIterator in data
                    ? digestStream(algorithm, data)
                    : subtle.digest(algorithm, data),
        };
    },

    /** Run each operation of a crypto as an operation on a scheduler, answered in begin order. */
    run<Subtle extends object>(subtle: Subtle, scheduler: Scheduler): Subtle {
        // count the listed operations, and read every other member as it is
        const operations: ReadonlySet<PropertyKey> = new Set(CRYPTO_OPERATIONS);

        return new Proxy(subtle, {
            get(target, property) {
                const member: unknown = Reflect.get(target, property);
                if (!operations.has(property) || typeof member !== "function") {
                    return member;
                }

                return (...parameters: unknown[]) => {
                    // run the operation as an operation, and a streamed digest as it is, as it waits on its chunks
                    const run = (): unknown => Reflect.apply(member, target, parameters);
                    const data = parameters[1];
                    const isStream =
                        property === "digest" &&
                        typeof data === "object" &&
                        data !== null &&
                        Symbol.asyncIterator in data;

                    return isStream ? run() : scheduler.run(() => Promise.resolve(run()));
                };
            },
        });
    },
};

/** Hash a stream with the WebCrypto once its chunks gathered. */
async function gather(algorithm: DigestAlgorithm, chunks: AsyncIterable<Uint8Array>) {
    // gather the chunks into one buffer
    const parts: Uint8Array[] = [];
    let length = 0;
    for await (const chunk of chunks) {
        parts.push(chunk);
        length += chunk.byteLength;
    }
    const bytes = new Uint8Array(length);
    let offset = 0;
    for (const part of parts) {
        bytes.set(part, offset);
        offset += part.byteLength;
    }

    return crypto.subtle.digest(algorithm, bytes);
}
