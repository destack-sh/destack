import type { DeclarationDescription } from "@destack/package";
import type { CollectionDescription, CollectionType } from "../declare/collection.ts";

/** Describe a collection for manifests. */
export function describeCollection({
    description,
}: Pick<CollectionType, "description">): CollectionDescription {
    return description;
}

/** Describe the record types a collection provides to other packages. */
export function describeRecords({
    description,
}: Pick<CollectionType, "description">): NonNullable<DeclarationDescription["provides"]> {
    const { types, account } = description;

    return types.map((type) => (account === null ? { ...type, isPublic: true } : type));
}
