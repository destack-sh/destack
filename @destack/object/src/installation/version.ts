import { DeclarationName, PackageId } from "@destack/package";
import { PackagePath } from "@destack/package/file";
import { type Identifier, schema, Version } from "@destack/schema";
import { AccessName } from "@destack/sync";
import { InstallationName } from "./name.ts";

/** A package directory within a repository or checkout, or its root. */
export const PackageDirectory = Object.assign(schema.union([schema.literal("."), PackagePath]), {
    /** Read a path relative to the repository's root as a package directory, the root as `.`. */
    of(path: string): PackageDirectory {
        return PackageDirectory.parse(path === "" ? "." : path);
    },
});
/** A package directory within a repository or checkout, or its root. */
export type PackageDirectory = schema.Infer<typeof PackageDirectory>;

/** A release a package runs: a version, its latest, or its machine's distribution's. */
export const ReleaseSelection = schema.object({
    /** Run a registry release of the package. */
    kind: schema.literal("release"),
    /** The version, `latest` to move with publishes, or `distribution` to move with Destack. */
    version: schema.union([Version, schema.literal("latest"), schema.literal("distribution")]),
});
/** A selection of a release of the package. */
export type ReleaseSelection = schema.Infer<typeof ReleaseSelection>;

/** The schema of the version an installation runs. */
const versions = schema.discriminatedUnion("kind", [
    ReleaseSelection,
    schema.object({
        /** Run a build of the installation's space. */
        kind: schema.literal("build"),
        /** The build. */
        build: schema.identifier("build"),
    }),
    schema.object({
        /** Run a computer's working tree live. */
        kind: schema.literal("checkout"),
        /** The computer holding the checkout. */
        machine: schema.identifier("machine"),
        /** The checkout. */
        checkout: schema.identifier("checkout"),
    }),
]);
/** The version an installation runs: a release of its package, a build, or a checkout. */
export const InstallationVersion = Object.assign(versions, {
    /** Report whether a version follows its package's latest release. */
    isLatest(version: InstallationVersion): boolean {
        return version.kind === "release" && version.version === "latest";
    },

    /** Read the version a release pins, none for a moving release, a build or a checkout. */
    pinned(version: InstallationVersion): string | undefined {
        return version.kind === "release" &&
            version.version !== "latest" &&
            version.version !== "distribution"
            ? version.version
            : undefined;
    },

    /** Read the build a version names, none for a release or a checkout. */
    build(version: InstallationVersion): Identifier<"build"> | undefined {
        return version.kind === "build" ? version.build : undefined;
    },

    /** Read the machine whose checkout a version names, none for a release or a build. */
    machine(version: InstallationVersion): Identifier<"machine"> | undefined {
        return version.kind === "checkout" ? version.machine : undefined;
    },

    /** Report whether a version follows the release its machine's distribution ships. */
    isDistribution(version: InstallationVersion): boolean {
        return version.kind === "release" && version.version === "distribution";
    },
});
/** The version an installation runs. */
export type InstallationVersion = schema.Infer<typeof versions>;

/** A bindable object a binding targets. */
export const BindingTarget = schema.union([
    schema.object({
        /** The bindable kind: a resource kind such as database, or a served kind such as secret. */
        type: AccessName,
        /** The object's key in this configuration. */
        name: DeclarationName,
    }),
    schema.object({
        /** The bindable kind: a resource kind such as database, or a served kind such as secret. */
        type: AccessName,
        /** The existing object in the destination space. */
        id: schema.anyIdentifier(),
    }),
    schema.object({
        /** An installation of another space. */
        type: schema.literal("installation"),
        /** The installation's name in that space. */
        name: InstallationName,
        /** The other space, which grants the binding. */
        spaceId: schema.identifier("space"),
    }),
]);
/** A bindable object a binding targets. */
export type BindingTarget = schema.Infer<typeof BindingTarget>;

/** The target an installation selects for one package declaration. */
export const BindingSelection = schema.object({
    /** The bound object. */
    target: BindingTarget,
    /** An exact version or generation to run with, else the target's current one. */
    version: schema.number().int().positive().exactOptional(),
});
/** The target an installation selects for one package declaration. */
export type BindingSelection = schema.Infer<typeof BindingSelection>;

/** The targets an installation selects for its package's declarations. */
export const InstallationBindings = schema.record(
    PackageId,
    schema.record(DeclarationName, BindingSelection),
);
/** The targets an installation selects for its package's declarations. */
export type InstallationBindings = schema.Infer<typeof InstallationBindings>;
