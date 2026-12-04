import { DeclarationName, PackageId, PackageVersion } from "@destack/package";
import { ResourceDescription } from "@destack/resource";
import type { schema } from "@destack/schema";

/** A resource declaration of an installation's package. */
export const ResourceRequirement = ResourceDescription.extend({
    /** The package declaring the resource. */
    package: PackageVersion,
    /** The resource's kind, such as database. */
    kind: DeclarationName,
    /** The package defining the resource's kind. */
    kindPackageId: PackageId,
});
/** A resource declaration of an installation's package. */
export type ResourceRequirement = schema.Infer<typeof ResourceRequirement>;
