import { ReleaseSource } from "@destack/object";
import { PackageId } from "@destack/package";
import { schema } from "@destack/schema";

/** The app a space installs at its creation and opens at: a package at a release. */
export const Home = schema.object({
    /** The package it installs. */
    packageId: PackageId,
    /** The release it follows: a version, a channel's, or the distribution's. */
    source: ReleaseSource,
});
/** The app a space installs at its creation and opens at. */
export type Home = schema.Infer<typeof Home>;
