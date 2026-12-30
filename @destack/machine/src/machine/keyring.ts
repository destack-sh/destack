import type { Bucket } from "@destack/bucket";
import { BucketError } from "@destack/bucket/error";
import type { Environment } from "@destack/environment";
import { Failure } from "@destack/error";
import type { KeyringEnvironment, LocalKeyring } from "@destack/identity";
import type { Envelope } from "@destack/identity/aws";
import { MachineError } from "../error/index.ts";

/** Maximum boot attempts when opening or creating the regional KMS keyring. */
const KEYRING_BOOT_ATTEMPTS = 3;

/** Initial backoff delay in milliseconds between transient KMS keyring retries. */
const KEYRING_RETRY_MILLISECONDS = 500;

/** Prefix checked to verify a region has no existing spaces before creating a new keyring. */
const ARCHIVES_PREFIX = "archives/";

/** Region-wide keyring sealed in the regional bucket under the region's KMS envelope. */
export const RegionKeyring = {
    /** Object key storing the KMS-sealed regional keyring in the region's bucket. */
    KEY: "keys/region-keyring.kms.json",

    /** Open the region's shared keyring via Envelope, retrying transient errors at boot. */
    async open(options: {
        /** Regional bucket storing `keys/region-keyring.kms.json` and `archives/`. */
        readonly bucket: Bucket;
        /** Envelope sealing and opening the keyset under the region's KMS key. */
        readonly envelope: Pick<Envelope, "owner" | "generate" | "keyring">;
        /** Host crypto, clock, and randomness for LocalKeyring generation and import. */
        readonly environment: KeyringEnvironment & Pick<Environment, "clock">;
    }): Promise<LocalKeyring> {
        let lastError: unknown;
        for (let attempt = 0; attempt < KEYRING_BOOT_ATTEMPTS; attempt += 1) {
            try {
                return await openOnce(options);
            } catch (error) {
                const failure = Failure.of(error);
                if (!Failure.isUnavailable(error) && !Failure.isTransient(failure)) {
                    throw error;
                }
                lastError = error;
                if (attempt + 1 < KEYRING_BOOT_ATTEMPTS) {
                    const delay = KEYRING_RETRY_MILLISECONDS * 2 ** attempt;
                    await options.environment.clock.sleep(delay);
                }
            }
        }
        throw lastError;
    },
} as const;

/** Attempt once to open or conditionally initialize the regional keyring. */
async function openOnce(options: {
    readonly bucket: Bucket;
    readonly envelope: Pick<Envelope, "owner" | "generate" | "keyring">;
    readonly environment: KeyringEnvironment;
}): Promise<LocalKeyring> {
    // open the existing sealed keyset if already present in the regional bucket
    const { bucket, envelope, environment } = options;
    const existing = await bucket.get(RegionKeyring.KEY);
    if (existing !== null) {
        return await envelope.keyring(await existing.text(), environment);
    }

    // refuse to create a new keyring when any space archive already exists in this region
    const spaces = await bucket.list({ prefix: ARCHIVES_PREFIX, limit: 1 });
    if (spaces.files.length > 0) {
        throw MachineError.of(
            "CONFIGURATION_BROKEN",
            `regional keyring '${RegionKeyring.KEY}' is missing for '${envelope.owner}'`,
        );
    }

    // generate a sealed keyset via Envelope and publish it conditionally so concurrent boots converge
    const keyset = await envelope.generate(environment);
    try {
        await bucket.put(RegionKeyring.KEY, keyset, {
            httpMetadata: { contentType: "application/json" },
            onlyIf: { etagDoesNotMatch: "*" },
        });

        return await envelope.keyring(keyset, environment);
    } catch (error) {
        // if another server won the conditional create, open the winner's keyset
        if (BucketError.is(error, "PRECONDITION_BLOCKED")) {
            const winner = await bucket.get(RegionKeyring.KEY);
            if (winner === null) {
                throw MachineError.of(
                    "CONFIGURATION_BROKEN",
                    `regional keyring '${RegionKeyring.KEY}' is missing after concurrent creation for '${envelope.owner}'`,
                );
            }

            return await envelope.keyring(await winner.text(), environment);
        }
        throw error;
    }
}
