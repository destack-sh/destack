import { PackageVersion } from "@destack/package";

/** The observability package, as clients address its intake. */
export const OBSERVABILITY_PACKAGE: PackageVersion = PackageVersion.parse(
    import.meta.destack.package,
);
