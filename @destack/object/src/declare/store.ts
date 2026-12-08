/** The root of the paths a store answers below the package serving it. */
const ROOT = "/store";

/** The paths a store answers below the package serving it. */
export const ObjectStorePath = {
    /** Open the store's connection. */
    connect: `${ROOT}/connect`,
    /** Serve files: parts by digest, and objects' files by their field. */
    file: `${ROOT}/file`,

    /** Stream a replica's pages to a follower. */
    stream: `${ROOT}/stream`,
    /** Push a replica's writes to their home. */
    push: `${ROOT}/push`,
    /** Read a scope's watermark. */
    watermark: `${ROOT}/watermark`,
    /** Call a method in a scope. */
    call: `${ROOT}/call`,
    /** Broadcast an event in a scope. */
    broadcast: `${ROOT}/broadcast`,
} as const;
