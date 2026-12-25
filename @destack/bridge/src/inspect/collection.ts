import type { CollectionDescription, CollectionType } from "../declare/collection.ts";

/** Describe a collection for manifests. */
export function describeCollection(collection: CollectionType): CollectionDescription {
    return collection.description;
}
