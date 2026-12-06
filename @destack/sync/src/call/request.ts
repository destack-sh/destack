import { LOG_WINDOW_MILLISECONDS } from "@destack/db";
import { Digest, type DigestCrypto, type UuidEnvironment, Uuid } from "@destack/schema";
import { SyncError } from "../error/error.ts";
import { Mutation } from "./call.ts";

/** How far a client's clock may run ahead when it creates a request identifier: five minutes. */
const CLIENT_CLOCK_TOLERANCE_MILLISECONDS = 5 * 60 * 1000;
/** The retry lifetime of a request identifier, which ends before the log drops its results. */
export const REQUEST_LIFETIME_MILLISECONDS =
    LOG_WINDOW_MILLISECONDS - CLIENT_CLOCK_TOLERANCE_MILLISECONDS;

/** The version digit of a derived request identifier (RFC 9562 5.8). */
const DERIVED = /^.{14}8/u;

/** The characters of a time-ordered UUID's leading time and its dash. */
const TIME_CHARACTERS = 14;

/** The bytes of a UUID. */
const UUID_BYTES = 16;

/** The bytes of the 48-bit Unix millisecond time leading a time-ordered UUID (RFC 9562 5.7). */
const TIME_BYTES = 6;

/** The version 8 nibble, in the high half of a UUID's seventh byte (RFC 9562 4.2). */
const VERSION_8 = 0x80;

/** The RFC 9562 variant, in the two high bits of a UUID's ninth byte (RFC 9562 4.1). */
const VARIANT = 0x80;

/** A timestamped request identifier reused across retries as its idempotency key. */
export const RequestId = {
    /** The schema of a request identifier: a UUIDv7 a caller created, or a UUIDv8 it derived. */
    schema: Mutation.shape.id,

    /** Create a request identifier from an environment, its time starting the retry period. */
    create(environment: UuidEnvironment): string {
        return Uuid.v7(environment);
    },

    /** Derive the request identifier of a key at a time, the same for every repeat. */
    async derive(time: number, key: string, crypto: DigestCrypto): Promise<string> {
        // lead with the 48-bit time and fill the rest from the key's SHA-256 digest
        const digest = Uint8Array.fromHex(await Digest.of(key, crypto));
        const bytes = new Uint8Array(UUID_BYTES);
        const view = new DataView(bytes.buffer);
        view.setBigUint64(0, BigInt(time) << 16n);
        bytes.set(digest.subarray(0, UUID_BYTES - TIME_BYTES), TIME_BYTES);

        // mark the version and the variant
        view.setUint8(6, (view.getUint8(6) & 0x0f) | VERSION_8);
        view.setUint8(8, (view.getUint8(8) & 0x3f) | VARIANT);
        const hex = bytes.toHex();

        return `${hex.slice(0, 8)}-${hex.slice(8, 12)}-${hex.slice(12, 16)}-${hex.slice(16, 20)}-${hex.slice(20)}`;
    },

    /** Read the key of a request identifier's request. */
    key(requestId: string): string {
        return DERIVED.test(requestId) ? requestId.slice(TIME_CHARACTERS) : requestId;
    },

    /** Read the retry deadline of a request identifier. */
    expiry(requestId: string, now: number): number {
        // read the time leading a created or derived identifier
        const key = RequestId.schema.parse(requestId);
        const createdAt = Number.parseInt(key.slice(0, 13).replaceAll("-", ""), 16);
        const expiresAt = createdAt + REQUEST_LIFETIME_MILLISECONDS;

        // reject keys outside the retry period
        if (createdAt > now + CLIENT_CLOCK_TOLERANCE_MILLISECONDS || expiresAt <= now) {
            throw SyncError.of(
                "POSITION_BLOCKED",
                "cannot retry the request: its identifier is outside its retry period",
            );
        }

        return expiresAt;
    },
};
