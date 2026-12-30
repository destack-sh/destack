import { MemoryBucket } from "@destack/bucket";
import { Envelope } from "@destack/identity/aws";
import { IdentityError } from "@destack/identity/error";
import { expect, refusal, test } from "@destack/test";
import { testSimulation } from "@destack/test/world";
import { RegionKeyring } from "./keyring.ts";

test("converge on one regional keyring", async () => {
    await using simulation = testSimulation();
    const environment = simulation.environment("host");
    const bucket = new MemoryBucket(environment);
    const envelope = new Envelope({ kind: "local" }, Envelope.region("eu"), undefined, environment);

    // boot two servers concurrently against the same empty regional bucket
    const [first, second] = await Promise.all([
        RegionKeyring.open({ bucket, envelope, environment }),
        RegionKeyring.open({ bucket, envelope, environment }),
    ]);

    // ciphertext encrypted by server 1 must decrypt on server 2
    const label = { label: "space-root", context: "space-1" };
    const encrypted = await first.encrypt(new TextEncoder().encode("secret-root"), label);
    const decrypted = new TextDecoder().decode(await second.decrypt(encrypted, label));
    expect({
        decrypted,
        hasKeyringObject: (await bucket.head(RegionKeyring.KEY)) !== null,
    }).toEqual({
        decrypted: "secret-root",
        hasKeyringObject: true,
    });
});

test("refuse keyring creation with existing archives", async () => {
    await using simulation = testSimulation();
    const environment = simulation.environment("host");
    const bucket = new MemoryBucket(environment);
    const envelope = new Envelope({ kind: "local" }, Envelope.region("eu"), undefined, environment);
    await bucket.put("archives/space-1/index.json", "{}");

    const error = await refusal(RegionKeyring.open({ bucket, envelope, environment }));
    expect(error).toEqual([
        "INTERNAL_SERVER_ERROR",
        "CONFIGURATION_BROKEN",
        "regional keyring 'keys/region-keyring.kms.json' is missing for 'region eu'",
    ]);
});

test("propagate KMS envelope errors", async () => {
    await using simulation = testSimulation();
    const environment = simulation.environment("host");
    const bucket = new MemoryBucket(environment);
    const local = new Envelope({ kind: "local" }, Envelope.region("eu"), undefined, environment);
    await RegionKeyring.open({ bucket, envelope: local, environment });

    // simulate KMS_UNAVAILABLE from Envelope.keyring and verify it surfaces unchanged
    const failingEnvelope: Pick<Envelope, "owner" | "generate" | "keyring"> = {
        owner: Envelope.region("eu"),
        generate: () => {
            throw IdentityError.of("KMS_UNAVAILABLE", "kms is unavailable");
        },
        keyring: () => {
            throw IdentityError.of("KMS_UNAVAILABLE", "kms is unavailable");
        },
    };
    const error = await simulation.wait(
        refusal(RegionKeyring.open({ bucket, envelope: failingEnvelope, environment })),
    );
    expect(error).toEqual(["SERVICE_UNAVAILABLE", "KMS_UNAVAILABLE", "kms is unavailable"]);
});
