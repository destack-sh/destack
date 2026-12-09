import { createRequire } from "node:module";
import { dirname, join } from "node:path";
import { fileURLToPath } from "node:url";
import type { FileSystem, Host } from "@destack/environment";
import { Resolver } from "@destack/package/resolver";
import type { Version } from "@destack/schema";

/** The compilers and lint rules on disk: a checked-out toolchain, or a workspace's packages. */
export class Toolchain {
    /** The toolchain's directory, absent in a workspace, whose packages resolve from source. */
    readonly directory: string | undefined;
    /** The version its compilers stamp builds with, absent for the starting process's own. */
    readonly version: Version | undefined;

    /** Read the tools from a directory, or from the source tree when absent, at a version. */
    private constructor(directory: string | undefined, version: Version | undefined) {
        this.directory = directory;
        this.version = version;
    }

    /** Read the tools a workspace installed, at a version, else the starting process's. */
    static workspace(version?: Version): Toolchain {
        return new Toolchain(undefined, version);
    }

    /** Read the tools of a toolchain directory, at a version, else the starting process's. */
    static at(directory: string, version?: Version): Toolchain {
        return new Toolchain(directory, version);
    }

    /** Open the engine's resolver: the toolchain's installed engine, else the workspace's. */
    async engine(files: FileSystem): Promise<Resolver> {
        // take the version the toolchain runs its packages at
        const version = this.version ?? import.meta.destack.package.version;

        // take the source workspace's engine
        if (this.directory === undefined) {
            return await Resolver.host(files, version);
        }
        // take the engine the toolchain installs
        else {
            const installed = await Resolver.installed(join(this.directory, "node_modules"), files);

            return await Resolver.engine(installed, files, version);
        }
    }

    /** Read the directory of this package, whose dependencies are the checking tools. */
    static packageDirectory(): string {
        return fileURLToPath(new URL("../..", import.meta.url));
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

    /** Find the module with this package's lint rules: the toolchain's bundle, or the source. */
    lint(): string {
        return this.directory === undefined
            ? fileURLToPath(new URL("../lint/index.ts", import.meta.url))
            : join(this.directory, "lint.js");
    }
}
