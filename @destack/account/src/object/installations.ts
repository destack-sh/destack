import { ReleaseSource } from "@destack/object";
import { PackageId } from "@destack/package";
import { schema } from "@destack/schema";

/** The packages a space installs at its creation, each by name at a release, Home among them. */
export const Installations = schema.array(
    schema.object({
        /** The installation's name in the space. */
        name: schema.string().min(1),
        /** The package it installs. */
        packageId: PackageId,
        /** The release it follows: a version, a channel's, or the distribution's. */
        source: ReleaseSource,
    }),
);
/** The packages a space installs at its creation, each by name at a release, Home among them. */
export type Installations = schema.Infer<typeof Installations>;
