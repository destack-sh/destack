import type { DeclarationDescription } from "@destack/package";
import type { CollectionDescription, CollectionType } from "../declare/collection.ts";

/** Describe a collection for manifests. */
export function describeCollection(collection: CollectionType): CollectionDescription {
    return collection.description;
}

/** Describe the record type a collection provides to other packages. */
export function describeRecord({
    description,
}: CollectionType): NonNullable<DeclarationDescription["provides"]> {
    const { type, account } = description;

    return [account === null ? { ...type, isPublic: true } : type];
}
