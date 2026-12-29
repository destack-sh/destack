import { BlobStore, type DatabaseConnection } from "@destack/db/database";
import { MemoryBlobStorage } from "@destack/resource";
import type { EventKind } from "@destack/event";
import { DatabasePersonalKeyring, EventStore } from "@destack/event/store";
import { call } from "../audit/call.ts";
import type { Environment } from "@destack/environment";

/** Open a test store's blobs in memory over its database. */
export function testBlobs(
    database: DatabaseConnection,
    environment: Pick<Environment, "clock" | "crypto" | "random" | "telemetry">,
): BlobStore {
    return new BlobStore({
        storage: new MemoryBlobStorage(environment.crypto),
        database,
        environment,
    });
}

/** Open a test store's event log over blobs in memory, recording the calls and some kinds. */
export async function testEvents(
    database: DatabaseConnection,
    environment: Pick<Environment, "clock" | "crypto" | "random" | "telemetry">,
    kinds: readonly EventKind[] = [],
): Promise<EventStore> {
    // store the blobs in memory
    const blobs = testBlobs(database, environment);

    // record the calls and the given kinds over the blobs
    return new EventStore({
        blobs,
        kinds: [...new Map([call.eventKind(), ...kinds].map((kind) => [kind.key, kind])).values()],
        personal: new DatabasePersonalKeyring(database, environment),
        environment,
    });
}
