/** The root of the paths a store answers below the package serving it. */
const ROOT = "/store";

/** The paths a store answers below the package serving it. */
export const ObjectStorePath = {
    /** Open the store's connection. */
    connect: `${ROOT}/connect`,
    /** Serve files: parts by digest, and objects' files by their field. */
    file: `${ROOT}/file`,
    /** Take a push too long for a message of the connection. */
    push: `${ROOT}/push`,
} as const;
