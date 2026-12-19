import { type InstallationSource, LATEST_CHANNEL, ReleaseSource } from "@destack/object";
import { type PackageId, PackageName } from "@destack/package";
import type { Installation } from "@destack/installation/object";
import { Release } from "@destack/registry/object";
import { RegistryError } from "@destack/registry/error";
import { type Identifier } from "@destack/schema";
import installationPackage from "@destack/installation/package";
import { HOME_INSTALLATION } from "@destack/account/object";
import type { CommandContext } from "../command/context.ts";
import { CliError } from "../error/index.ts";

/** The separator of a package specifier's version or tag. */
const VERSION_SEPARATOR = "@";

/** A directory argument: one starting with `.` or `/`, such as `.`, `./site` or `/work/site`. */
const DIRECTORY_PATTERN = /^[./]/u;

/** A package a command names: a release or channel, or a checkout's package directory. */
export type PackageSpecifier =
    | {
          /** A package's release by version, or the release a channel points at. */
          readonly kind: "release";
          /** The package's name, such as @ada/tasks. */
          readonly name: string;
          /** The version or channel asked for, absent for the latest. */
          readonly release: string | null;
      }
    | {
          /** A package directory of a checkout on this computer. */
          readonly kind: "checkout";
          /** The directory, relative to the working directory or absolute. */
          readonly directory: string;
      };

/** Read package specifiers. */
export const PackageSpecifier = {
    /** Read `@scope/name[@version]` or `./dir`. */
    read(text: string): PackageSpecifier {
        // read a checkout's directory by its path
        if (DIRECTORY_PATTERN.test(text)) {
            return { kind: "checkout", directory: text };
        }

        // read a package's version or channel after its name's leading separator
        const separator = text.lastIndexOf(VERSION_SEPARATOR);
        const name = separator > 0 ? text.slice(0, separator) : text;
        if (!PackageName.safeParse(name).success) {
            throw CliError.of(
                "USAGE_INVALID",
                `package '${text}' is invalid: use @scope/name[@version]`,
            );
        }

        return {
            kind: "release",
            name,
            release: separator > 0 ? text.slice(separator + 1) : null,
        };
    },

    /** Read `@scope/name[@version|@channel]`, refusing a checkout. */
    release(text: string): Extract<PackageSpecifier, { readonly kind: "release" }> {
        const specifier = PackageSpecifier.read(text);
        if (specifier.kind !== "release") {
            throw CliError.of(
                "USAGE_INVALID",
                `package '${text}' is invalid: use @scope/name[@version], not a branch`,
            );
        }

        return specifier;
    },
};

/** The parent a command asks for: home for a new installation by default, none, or a named one. */
export type InstallationParentOption =
    | { readonly kind: "default" }
    | { readonly kind: "none" }
    | { readonly kind: "named"; readonly name: string };

/** What an installation runs: the package, its source, and what to report. */
export class InstallationTarget {
    /** The installed package. */
    readonly packageId: PackageId;
    /** The version it is installed at by name. */
    readonly source: InstallationSource;
    /** The installation's name unless one is asked for. */
    readonly fallback: string;
    /** What the JSON output reports of it. */
    readonly output: Readonly<Record<string, string | null>>;
    /** What the terminal output says it runs and follows. */
    readonly detail: string;
    /** Whether the person asked for what it runs: a version, a channel or a checkout. */
    readonly isExplicit: boolean;

    /** Take the package, its version and what to report. */
    constructor(
        fields: Pick<
            InstallationTarget,
            "packageId" | "source" | "fallback" | "output" | "detail" | "isExplicit"
        >,
    ) {
        // set the package, its version and what to report
        this.packageId = fields.packageId;
        this.source = fields.source;
        this.fallback = fields.fallback;
        this.output = fields.output;
        this.detail = fields.detail;
        this.isExplicit = fields.isExplicit;
    }

    /** Resolve a package's release or channel: a version pins its release, a channel follows it. */
    static async release(
        specifier: Extract<PackageSpecifier, { readonly kind: "release" }>,
        context: CommandContext,
    ): Promise<InstallationTarget> {
        // take the package's name and the version or channel asked for, else the latest
        const { name: packageName } = specifier;
        const asked = specifier.release ?? LATEST_CHANNEL;
        const source = ReleaseSource.of(asked);

        // find the package's release asked, naming the package the person asked for
        const { client, home, package: found } = await context.published(packageName);
        if (found === undefined) {
            throw CliError.of("PACKAGE_NOT_FOUND", `package '${packageName}' not found`);
        }
        const resolved = await Release.find(client, home, found.id, source).catch(
            (error: unknown) => {
                if (RegistryError.is(error, "RELEASE_NOT_FOUND")) {
                    throw CliError.of(
                        "RELEASE_NOT_FOUND",
                        `release '${asked}' of '${packageName}' not found`,
                        { cause: error },
                    );
                }
                throw error;
            },
        );
        const released = resolved.version;

        // follow a channel, else pin the release
        const followed = source.kind === "channel" ? source.channel : null;
        const updates = followed === null ? "pinned" : `${followed}, updates automatically`;

        return new InstallationTarget({
            packageId: found.id,
            source: followed === null ? { kind: "release", version: released } : source,
            fallback: PackageName.split(packageName).local,
            output: {
                package: packageName,
                version: released,
                follows: followed,
            },
            detail: `${packageName} ${released} · ${updates}`,
            isExplicit: specifier.release !== null,
        });
    }

    /** Create the package's installation in a space, or change its installed one as asked. */
    async install(
        space: Identifier<"space">,
        asked: string | undefined,
        parent: InstallationParentOption,
        trust: Installation["trust"] | undefined,
        context: CommandContext,
    ): Promise<{ readonly id: Identifier<"installation">; readonly name: string }> {
        // read the package's installation, of which a space has one, and the one of that name
        const stacks = await context.package(installationPackage, await context.place(space));
        const find = async (where: { readonly packageId: PackageId } | { readonly name: string }) =>
            (await stacks.installation.findMany({ scope: space, where, limit: 1 }))[0];
        const { packageId, source } = this;
        const installed = await find({ packageId });
        const name = asked ?? installed?.name ?? this.fallback;

        // find the parent asked for, the space's home for a new installation by default
        const parentName =
            parent.kind === "named"
                ? parent.name
                : parent.kind === "default" && installed === undefined
                  ? HOME_INSTALLATION
                  : undefined;
        const found = parentName === undefined ? undefined : await find({ name: parentName });
        if (parentName !== undefined && found === undefined) {
            throw CliError.of(
                "INSTALLATION_NOT_FOUND",
                `installation '${parentName}' not found: place '${name}' below an installation of the space`,
            );
        }
        const placed =
            found !== undefined
                ? { parent: { id: found.id } }
                : parent.kind === "none"
                  ? { parent: null }
                  : {};

        // create it, refusing a name another package's installation has
        if (installed === undefined) {
            if ((await find({ name })) !== undefined) {
                throw CliError.of(
                    "INSTALLATION_NAME_EXISTS",
                    `installation '${name}' already exists: it installs another package, so choose another name with --name`,
                );
            }
            const created = await stacks.installation.create({
                scope: space,
                packageId,
                source,
                ...(found === undefined ? {} : { parent: { id: found.id } }),
                name,
                trust: trust ?? "untrusted",
            });

            return { id: created.id, name };
        }
        // refuse another name for the package's one installation
        else if (installed.name !== name) {
            throw CliError.of(
                "INSTALLATION_NAME_EXISTS",
                `installation '${installed.name}' already exists: it is the package's one installation in the space, so leave --name out`,
            );
        }
        // refuse a reinstall that asks for nothing
        else if (!this.isExplicit && parent.kind === "default" && trust === undefined) {
            throw CliError.of(
                "INSTALLATION_NAME_EXISTS",
                `installation '${installed.name}' already exists: give a version or channel, such as @latest, to change what it runs`,
            );
        }
        // change its source, placement and trust as asked
        else {
            await stacks.installation.update({
                scope: space,
                id: installed.id,
                revision: installed.revision,
                ...(this.isExplicit ? { source } : {}),
                ...placed,
                kind: "manual",
                ...(trust === undefined ? {} : { trust }),
            });

            return { id: installed.id, name };
        }
    }
}
