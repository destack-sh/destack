import type { SourceDescription, SourceType } from "../declare/source.ts";

/** Describe a source for manifests. */
export function describeSource(source: SourceType): SourceDescription {
    return source.description;
}
