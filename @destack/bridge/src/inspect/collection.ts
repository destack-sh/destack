import type { Collection, CollectionDescription } from "../declare/collection.ts";

/** Describe a collection for manifests. */
export function describeCollection(collection: Collection): CollectionDescription {
    return collection.description;
}
