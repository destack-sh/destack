import { createRequire } from "node:module";
import { dirname, join } from "node:path";
import type { FileSystem, Host } from "@destack/environment";
import type { Digest, Version } from "@destack/schema";
import { Resolver } from "../resolver/index.ts";

/** The compilers and lint rules on disk: a checked-out toolchain, or a workspace's packages. */
export class Toolchain {
    /** The toolchain's directory, absent in a workspace, whose packages resolve from source. */
    readonly directory: string | undefined;
    /** The version its compilers stamp builds with, absent for the starting process's own. */
    readonly version: Version | undefined;
    /** The paths of the toolchain's files below its directory, by digest. */
    readonly #paths: ReadonlyMap<Digest, string>;

    /** Read the tools from a directory, or from the source tree when absent, at a version. */
    private constructor(
        directory: string | undefined,
        version: Version | undefined,
        paths: ReadonlyMap<Digest, string>,
    ) {
        this.directory = directory;
        this.version = version;
        this.#paths = paths;
    }

    /** Read the tools a workspace installed, at a version, else the starting process's. */
    static workspace(version?: Version): Toolchain {
        return new Toolchain(undefined, version, new Map());
    }

    /** Read the tools of a toolchain directory with its files' paths, at a version if given. */
    static at(
        directory: string,
        version?: Version,
        paths: ReadonlyMap<Digest, string> = new Map(),
    ): Toolchain {
        return new Toolchain(directory, version, paths);
    }

    /** Find where a file of the toolchain lies by its digest, absent for one it lacks. */
    file(digest: Digest): string | undefined {
        const path = this.#paths.get(digest);

        return this.directory === undefined || path === undefined
            ? undefined
            : join(this.directory, path);
    }

    /** Open the engine's resolver: the toolchain's installed engine, else the workspace's. */
    async engine(
        files: FileSystem,
        versions: Readonly<Record<string, Version>> = {},
    ): Promise<Resolver> {
        // take the version the toolchain runs its packages at
        const version = this.version ?? import.meta.destack.package.version;

        // take the source workspace's engine
        if (this.directory === undefined) {
            return await Resolver.host(files, version, versions);
        }
        // take the engine the toolchain installs
        else {
            const installed = await Resolver.installed(join(this.directory, "node_modules"), files);

            return await Resolver.engine(installed, files, version, versions);
        }
    }

    /** Read the suffix of a platform's native addon packages. */
    static platform(host: Host): string {
        const { os, architecture } = host;

        return `${os}-${architecture}${os === "linux" ? "-gnu" : ""}`;
    }

    /** Find an installed package among the toolchain's, else from a package's own directory. */
    locate(chain: readonly string[], from: string): string {
        // find the last package among the toolchain's, else each package from the one before
        const names = this.directory === undefined ? chain : chain.slice(-1);
        let directory = this.directory ?? from;
        for (const name of names) {
            const require = createRequire(join(directory, "package.json"));
            directory = dirname(require.resolve(`${name}/package.json`));
        }

        return directory;
    }
}
