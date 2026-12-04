import { schema } from "@destack/schema";
import { PackageDirectory } from "@destack/object";
import { ObjectReference } from "@destack/sync";

/** A build for the installation following it to deploy. */
export const Submission = schema.object({
    /** The tag, release, reference or checkout row the installation runs, absent for the host's. */
    version: ObjectReference.exactOptional(),
    /** The package directory within a repository or checkout. */
    directory: PackageDirectory.exactOptional(),
    /** The succeeded build of the space to deploy. */
    build: schema.identifier("build"),
});
/** A build submitted to the installation following it. */
export type Submission = schema.Infer<typeof Submission>;
