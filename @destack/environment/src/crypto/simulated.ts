import type { ECDSA } from "@noble/curves/abstract/weierstrass.js";
import { p256, p384 } from "@noble/curves/nist.js";
import { present } from "@destack/schema";
import type { Random } from "../random/random.ts";
import type {
    BufferSource,
    Crypto,
    HashAlgorithm,
    JsonWebKey,
    KeyAlgorithm,
    KeyFormat,
    KeyPairAlgorithm,
    KeyUsage,
} from "./crypto.ts";

/** Each seeded curve's ECDSA and PKCS #8 head before its private scalar (SEC 2, RFC 5915). */
const CURVES: Readonly<Record<string, { readonly ecdsa: ECDSA; readonly head: Uint8Array }>> = {
    "P-256": {
        ecdsa: p256,
        head: Uint8Array.fromHex(
            "3041020100301306072a8648ce3d020106082a8648ce3d030107042730250201010420",
        ),
    },
    "P-384": {
        ecdsa: p384,
        head: Uint8Array.fromHex(
            "304e020100301006072a8648ce3d020106052b81040022043730350201010430",
        ),
    },
};

/** The bytes of an Ed25519 or X25519 private key (RFC 8032, RFC 7748). */
const MONTGOMERY_KEY_BYTES = 32;

/** The PKCS #8 head of an Ed25519 and an X25519 key, before its private bytes (RFC 8410). */
const PKCS8_HEADS = {
    Ed25519: Uint8Array.fromHex("302e020100300506032b657004220420"),
    X25519: Uint8Array.fromHex("302e020100300506032b656e04220420"),
} as const;

/** The block bytes of each HMAC hash, an HMAC key's default length (FIPS 180-4). */
const HASH_BLOCK_BYTES: Readonly<Record<string, number>> = {
    "SHA-1": 64,
    "SHA-256": 64,
    "SHA-384": 128,
    "SHA-512": 128,
};

/** The usages of a key pair's private and public halves, by the algorithm's name. */
const PAIR_USAGES: Readonly<Record<string, { private: KeyUsage[]; public: KeyUsage[] }>> = {
    ECDSA: { private: ["sign"], public: ["verify"] },
    ECDH: { private: ["deriveBits", "deriveKey"], public: [] },
    Ed25519: { private: ["sign"], public: ["verify"] },
    X25519: { private: ["deriveBits", "deriveKey"], public: [] },
};

/** The parameters of a key import, as WebCrypto takes them. */
type ImportAlgorithm = Parameters<SubtleCrypto["importKey"]>[2];

/** The parameters of a signature, as WebCrypto takes them. */
type SignAlgorithm = Parameters<SubtleCrypto["sign"]>[0];

/** The parameters of an ECDSA signature, with its hash. */
type EcdsaAlgorithm = { readonly name: "ECDSA"; readonly hash: HashAlgorithm };

/** A world's crypto: keys from its seeded random, and RFC 6979 ECDSA signatures over them. */
export class SimulatedCrypto implements Crypto {
    /** The crypto every other operation runs on. */
    readonly #source: Crypto;
    /** The world's seeded randomness, which key generation draws. */
    readonly #random: Random;
    /** The private scalar of each ECDSA key the crypto generated or imported. */
    readonly #scalars = new WeakMap<CryptoKey, Uint8Array>();

    /** Decrypt data as the source does. */
    readonly decrypt: Crypto["decrypt"];
    /** Derive bits as the source does. */
    readonly deriveBits: Crypto["deriveBits"];
    /** Derive a key as the source does. */
    readonly deriveKey: Crypto["deriveKey"];
    /** Hash data as the source does. */
    readonly digest: Crypto["digest"];
    /** Encrypt data as the source does. */
    readonly encrypt: Crypto["encrypt"];
    /** Export a key as the source does. */
    readonly exportKey: Crypto["exportKey"];
    /** Verify a signature as the source does. */
    readonly verify: Crypto["verify"];
    /** Wrap a key as the source does. */
    readonly wrapKey: Crypto["wrapKey"];
    /** Unwrap a key as the source does. */
    readonly unwrapKey: Crypto["unwrapKey"];

    /** Take a crypto for every other operation, and the world's randomness. */
    constructor(source: Crypto, random: Random) {
        // take the source and randomness
        this.#source = source;
        this.#random = random;

        // run every other operation on the source
        this.decrypt = source.decrypt;
        this.deriveBits = source.deriveBits;
        this.deriveKey = source.deriveKey;
        this.digest = source.digest;
        this.encrypt = source.encrypt;
        this.exportKey = source.exportKey;
        this.verify = source.verify;
        this.wrapKey = source.wrapKey;
        this.unwrapKey = source.unwrapKey;
    }

    /** Generate a secret key from the seeded random: AES of its length, HMAC of its hash's. */
    async generateKey(
        algorithm: KeyAlgorithm,
        extractable: boolean,
        usages: readonly KeyUsage[],
    ): Promise<CryptoKey> {
        // draw an AES key of its length
        const { name } = algorithm;
        if (!("hash" in algorithm)) {
            const bytes = this.#random.bytes(algorithm.length / 8);

            return await this.#source.importKey("raw", bytes, algorithm, extractable, [...usages]);
        }
        // draw an HMAC key of its length, else of its hash's block
        else if (name === "HMAC") {
            const hash = hashName(algorithm.hash);
            const block = HASH_BLOCK_BYTES[hash];
            if (block === undefined) {
                throw new TypeError(`hash '${hash}' is unsupported for a seeded HMAC key`);
            }
            const length = algorithm.length === undefined ? block : algorithm.length / 8;
            const bytes = this.#random.bytes(length);

            return await this.#source.importKey("raw", bytes, algorithm, extractable, [...usages]);
        }
        // refuse other types
        else {
            throw new TypeError(`algorithm '${name}' is unsupported for seeded key generation`);
        }
    }

    /** Generate a key pair from the seeded random: NIST curves, Ed25519, X25519. */
    async generateKeyPair(
        algorithm: KeyPairAlgorithm,
        extractable: boolean,
        usages: readonly KeyUsage[],
    ): Promise<CryptoKeyPair> {
        // derive a NIST curve scalar from a seed of the curve's length (FIPS 186-5 A.2.1)
        const { name } = algorithm;
        const curve = "namedCurve" in algorithm ? CURVES[algorithm.namedCurve] : undefined;
        if (curve !== undefined) {
            const { ecdsa } = curve;
            const seed = present(ecdsa.lengths.seed, `the seed length of ${name}`);
            const scalar = ecdsa.utils.randomSecretKey(this.#random.bytes(seed));
            const pair = await this.#pair(algorithm, curve.head, scalar, extractable, usages);
            this.#scalars.set(pair.privateKey, scalar);

            return pair;
        }
        // draw an Ed25519 or X25519 private key
        else if (name === "Ed25519" || name === "X25519") {
            const bytes = this.#random.bytes(MONTGOMERY_KEY_BYTES);

            return await this.#pair(algorithm, PKCS8_HEADS[name], bytes, extractable, usages);
        }
        // NOTE #Incomplete: WebCrypto cannot seed RSA generation, so RSA pairs stay unseeded
        else if (name.startsWith("RSA")) {
            return await this.#source.generateKeyPair(algorithm, extractable, usages);
        }
        // refuse other types
        else {
            throw new TypeError(`algorithm '${name}' is unsupported for seeded key generation`);
        }
    }

    /** Import a key, recording an ECDSA private key's scalar from an extractable copy. */
    async importKey(
        format: KeyFormat,
        data: JsonWebKey | BufferSource,
        algorithm: ImportAlgorithm,
        extractable: boolean,
        usages: Iterable<KeyUsage>,
    ): Promise<CryptoKey> {
        // import the key as asked
        const key = await this.#import(format, data, algorithm, extractable, [...usages]);
        if (key.algorithm.name !== "ECDSA" || key.type !== "private") {
            return key;
        }

        // read its scalar from a copy imported the same way, but extractable
        const copy = await this.#import(format, data, algorithm, true, key.usages);
        const { d: scalar } = await this.#source.exportKey("jwk", copy);
        const encoded = present(scalar, "the exported key's scalar");
        this.#scalars.set(key, Uint8Array.fromBase64(encoded, { alphabet: "base64url" }));

        return key;
    }

    /** Sign data: ECDSA by RFC 6979 over a known scalar, the rest as the source does. */
    async sign(algorithm: SignAlgorithm, key: CryptoKey, data: BufferSource): Promise<ArrayBuffer> {
        // sign every other algorithm as the source does, as their signatures are deterministic
        if (!isEcdsa(algorithm)) {
            return await this.#source.sign(algorithm, key, data);
        }

        // read the key's curve and scalar, refusing a key the world did not make or import
        const scalar = this.#scalars.get(key);
        const namedCurve: unknown = Reflect.get(key.algorithm, "namedCurve");
        const curve = typeof namedCurve === "string" ? CURVES[namedCurve] : undefined;
        if (scalar === undefined || curve === undefined) {
            throw new TypeError("ECDSA key is unknown to the simulated crypto");
        }

        // hash the data, then sign the digest with RFC 6979's nonce
        const bytes = ArrayBuffer.isView(data)
            ? new Uint8Array(data.buffer, data.byteOffset, data.byteLength).slice()
            : new Uint8Array(data).slice();
        const digest = new Uint8Array(await this.#source.digest(hashName(algorithm.hash), bytes));

        return curve.ecdsa.sign(digest, scalar, { prehash: false }).buffer;
    }

    /** Import a pair from private bytes under a PKCS #8 head, reading its public half as a JWK. */
    async #pair(
        algorithm: KeyPairAlgorithm,
        head: Uint8Array,
        bytes: Uint8Array,
        extractable: boolean,
        usages: readonly KeyUsage[],
    ): Promise<CryptoKeyPair> {
        // split the requested usages between the halves
        const split = PAIR_USAGES[algorithm.name];
        if (split === undefined) {
            throw new TypeError(`algorithm '${algorithm.name}' has no seeded key pair`);
        }
        const privateUsages = usages.filter((usage) => split.private.includes(usage));
        const publicUsages = usages.filter((usage) => split.public.includes(usage));

        // import the private half, then read the public half from an extractable copy
        const source = this.#source;
        const pkcs8 = new Uint8Array([...head, ...bytes]);
        const privateKey = await source.importKey(
            "pkcs8",
            pkcs8,
            algorithm,
            extractable,
            privateUsages,
        );
        const readable = await source.importKey("pkcs8", pkcs8, algorithm, true, privateUsages);
        const {
            d: _d,
            key_ops: _operations,
            ...publicJwk
        } = await source.exportKey("jwk", readable);
        const publicKey = await source.importKey("jwk", publicJwk, algorithm, true, publicUsages);

        return { privateKey, publicKey };
    }

    /** Import a key on the source, a JWK in its format and bytes in the others. */
    async #import(
        format: KeyFormat,
        data: JsonWebKey | BufferSource,
        algorithm: ImportAlgorithm,
        extractable: boolean,
        usages: readonly KeyUsage[],
    ): Promise<CryptoKey> {
        // import a JWK
        if (format === "jwk" && !isBytes(data)) {
            return await this.#source.importKey(format, data, algorithm, extractable, [...usages]);
        }
        // import bytes
        else if (format !== "jwk" && isBytes(data)) {
            return await this.#source.importKey(format, data, algorithm, extractable, [...usages]);
        }
        // refuse a format its data does not fit
        else {
            throw new TypeError(`key import is invalid: the data does not fit format '${format}'`);
        }
    }
}

/** Read a hash's name from its WebCrypto identifier. */
function hashName(hash: HashAlgorithm): string {
    return typeof hash === "string" ? hash : hash.name;
}

/** Decide whether signing parameters are ECDSA's, which name a hash. */
function isEcdsa(algorithm: SignAlgorithm): algorithm is SignAlgorithm & EcdsaAlgorithm {
    return typeof algorithm !== "string" && algorithm.name === "ECDSA" && "hash" in algorithm;
}

/** Decide whether key data is bytes rather than a JWK. */
function isBytes(data: JsonWebKey | BufferSource): data is BufferSource {
    return ArrayBuffer.isView(data) || data instanceof ArrayBuffer;
}
