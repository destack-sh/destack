import { expect, test } from "@destack/test";
import { SimulatedRandom } from "../random/simulated.ts";
import { Crypto, type KeyAlgorithm, type KeyPairAlgorithm } from "./crypto.ts";
import { SimulatedCrypto } from "./simulated.ts";

/** The seed both generations share. */
const SEED = 7;

/** The ECDSA signature algorithm the tests sign with. */
const ES256 = { name: "ECDSA", hash: "SHA-256" } as const;

/** Read a buffer as hex. */
function hex(buffer: ArrayBuffer): string {
    return new Uint8Array(buffer).toHex();
}

/** Generate one key of each seeded type and an ECDSA signature, reading each as hex. */
async function generateAll(seed: number): Promise<Record<string, string>> {
    // generate from a crypto seeded alike
    const crypto = new SimulatedCrypto(Crypto.system, new SimulatedRandom(seed));
    const pair = async (algorithm: KeyPairAlgorithm, usages: KeyUsage[]) =>
        await crypto.generateKeyPair(algorithm, true, usages);
    const secret = async (algorithm: KeyAlgorithm, usages: KeyUsage[]) =>
        hex(await crypto.exportKey("raw", await crypto.generateKey(algorithm, true, usages)));
    const publicHex = async (generated: CryptoKeyPair) =>
        hex(await crypto.exportKey("raw", generated.publicKey));

    // sign bytes with the P-256 pair
    const ecdsa = await pair({ name: "ECDSA", namedCurve: "P-256" }, ["sign", "verify"]);
    const signature = await crypto.sign(ES256, ecdsa.privateKey, new TextEncoder().encode("x"));

    return {
        ecdsa: await publicHex(ecdsa),
        signature: hex(signature),
        p384: await publicHex(await pair({ name: "ECDSA", namedCurve: "P-384" }, ["sign"])),
        ecdh: await publicHex(await pair({ name: "ECDH", namedCurve: "P-256" }, ["deriveBits"])),
        ed25519: await publicHex(await pair({ name: "Ed25519" }, ["sign", "verify"])),
        x25519: await publicHex(await pair({ name: "X25519" }, ["deriveBits"])),
        aes: await secret({ name: "AES-GCM", length: 256 }, ["encrypt", "decrypt"]),
        hmac: await secret({ name: "HMAC", hash: "SHA-256" }, ["sign"]),
    };
}

test("generate the same keys and signatures under one seed", async () => {
    // generate each type twice under one seed, and once under another
    const first = await generateAll(SEED);
    const second = await generateAll(SEED);
    const other = await generateAll(SEED + 1);

    // expect equal keys and signatures under the seed, and each different under the other
    expect(second).toEqual(first);
    expect(Object.keys(first).filter((type) => first[type] === other[type])).toEqual([]);
});

test("sign and verify with a seeded pair", async () => {
    // sign bytes with a seeded P-256 pair, and with its imported private half
    const crypto = new SimulatedCrypto(Crypto.system, new SimulatedRandom(SEED));
    const generated = await crypto.generateKeyPair({ name: "ECDSA", namedCurve: "P-256" }, true, [
        "sign",
        "verify",
    ]);
    const { privateKey, publicKey } = generated;
    const jwk = await crypto.exportKey("jwk", privateKey);
    const curve = { name: "ECDSA", namedCurve: "P-256" };
    const imported = await crypto.importKey("jwk", jwk, curve, false, ["sign"]);
    const data = new TextEncoder().encode("seeded");
    const signature = await crypto.sign(ES256, privateKey, data);

    // expect a verified signature, the same from the import, and the usages split between halves
    expect({
        isVerified: await crypto.verify(ES256, publicKey, signature, data),
        isRepeated:
            new Uint8Array(await crypto.sign(ES256, imported, data)).toHex() ===
            new Uint8Array(signature).toHex(),
        usages: { private: privateKey.usages, public: publicKey.usages },
    }).toEqual({
        isVerified: true,
        isRepeated: true,
        usages: { private: ["sign"], public: ["verify"] },
    });
});

test("refuse a curve it cannot seed", async () => {
    // generate a P-521 key from a simulated crypto
    const crypto = new SimulatedCrypto(Crypto.system, new SimulatedRandom(SEED));
    const generated = crypto.generateKeyPair({ name: "ECDSA", namedCurve: "P-521" }, true, [
        "sign",
    ]);

    // expect the refusal
    await expect(generated).rejects.toThrow(
        new TypeError("algorithm 'ECDSA' is unsupported for seeded key generation"),
    );
});

test("refuse to sign with an ECDSA key from outside the world", async () => {
    // sign with a key the system crypto generated
    const crypto = new SimulatedCrypto(Crypto.system, new SimulatedRandom(SEED));
    const { privateKey } = await Crypto.system.generateKeyPair(
        { name: "ECDSA", namedCurve: "P-256" },
        false,
        ["sign"],
    );
    const signed = crypto.sign(ES256, privateKey, new Uint8Array(1));

    // expect the refusal
    await expect(signed).rejects.toThrow(
        new TypeError("ECDSA key is unknown to the simulated crypto"),
    );
});
