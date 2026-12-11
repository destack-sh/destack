import { canonicalize } from "@destack/schema";
import { MANIFEST_FORMAT, type BuildManifest } from "./manifest.ts";

/** Write a new build's manifest in the written format as the canonical bytes its digest names. */
export function writeManifest(manifest: BuildManifest): Uint8Array<ArrayBuffer> {
    const written = MANIFEST_FORMAT.write(manifest);

    return new TextEncoder().encode(canonicalize(written));
}
