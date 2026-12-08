import { OriginPath } from "@destack/package";

/** The root of the paths a Cloudflare machine's worker and its objects call each other at. */
const ROOT = `${OriginPath.root}/cloudflare` as const;

/** The paths a Cloudflare machine's worker and its objects call each other at. */
export const CloudflarePath = {
    /** Start a placed space in its object. */
    start: `${ROOT}/start`,
    /** Take the work a space's traces measured. */
    traces: `${ROOT}/traces`,

    /** Answer operations on an object's databases. */
    database: `${ROOT}/database`,
    /** Read and write an object's content pages, each below by its digest. */
    content: `${ROOT}/content`,
    /** Answer an index object's own operations. */
    graph: `${ROOT}/graph`,
} as const;
