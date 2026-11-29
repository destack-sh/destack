import { DeclarationName, PackageId } from "@destack/package";
import { PackagePath } from "@destack/package/file";
import { schema, Version } from "@destack/schema";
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

/** A published registry release by version, immutable once published. */
export const Release = schema.object({
    /** A published registry release. */
    kind: schema.literal("release"),
    /** The released package version. */
    version: Version,
});

/** The package's latest release: its highest one not yanked, which moves as it publishes. */
export const Latest = schema.object({
    /** Follow the package's latest release. */
    kind: schema.literal("latest"),
});

/** The release its host provides, which moves as the host upgrades. */
export const Host = schema.object({
    /** Follow the release the host provides. */
    kind: schema.literal("host"),
});

/** The release an installation runs: by version, its package's latest, or as its host provides. */
export const ReleaseVersion = schema.discriminatedUnion("kind", [Release, Latest, Host]);
/** The release an installation runs. */
export type ReleaseVersion = schema.Infer<typeof ReleaseVersion>;

/** The schema of the version an installation runs. */
const versions = schema.discriminatedUnion("kind", [
    Release,
    Latest,
    Host,
    schema.object({
        /** Run a build of the installation's space. */
        kind: schema.literal("build"),
        /** The build. */
        build: schema.identifier("build"),
    }),
]);
/** The version an installation runs: a release, its package's latest, the host's or a build. */
export const InstallationVersion = Object.assign(versions, {
    /** Report whether a version resolves to a release: by version, the latest, or the host's. */
    isRelease(version: InstallationVersion): boolean {
        return version.kind === "release" || version.kind === "latest" || version.kind === "host";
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
