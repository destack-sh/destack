import { createPublicKey } from "node:crypto";
import { expect, refusal, test } from "@destack/test";
import { testHost } from "@destack/test/host";
import { readPublicKey } from "./key.ts";

test("refuse short RSA keys", async () => {
    // generate a 1024-bit RSA-PSS key and read its public PEM
    const { crypto } = testHost();
    const algorithm = {
        name: "RSA-PSS",
        hash: "SHA-256",
        modulusLength: 1024,
        publicExponent: new Uint8Array([1, 0, 1]),
    } as const;
    const pair = await crypto.generateKeyPair(algorithm, true, ["sign", "verify"]);
    const der = Buffer.from(await crypto.exportKey("spki", pair.publicKey));
    const document = createPublicKey({ key: der, format: "der", type: "spki" }).export({
        format: "pem",
        type: "spki",
    });

    expect(await refusal(() => readPublicKey(document))).toEqual([
        "BAD_REQUEST",
        "SIGNING_KEY_INVALID",
        "signing key is invalid: RSA keys must contain at least 2048 bits",
    ]);
});
