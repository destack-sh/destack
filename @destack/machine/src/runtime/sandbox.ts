import { MachineError } from "../error/index.ts";
import { BucketKind } from "@destack/bucket";
import { HostAddress } from "@destack/environment";
import { join } from "node:path";
import { fileURLToPath } from "node:url";
import { PackageError, type DirectoryGrant } from "@destack/package";
import { bunSqliteChannels } from "@destack/db/sqlite/host";
import { channelFiles } from "@destack/db/channel/socket";
import type { SandboxLimits, SandboxOptions } from "@destack/sandbox";
import type { InstanceSpec, WorkloadResource } from "./runtime.ts";

/** The journal files SQLite writes beside a database file. */
const SQLITE_SIBLINGS = ["-wal", "-shm", "-journal"];

/** The directories an instance runs in: its build, its dependency trees, its data and its cache. */
export interface InstanceLayout {
    /** The instance's directory with its build's files. */
    readonly build: string;
    /** The roots of the build's closure in the store's trees, which its dependencies link into. */
    readonly roots: readonly string[];
    /** The installation's data directory, always granted. */
    readonly data: string;
    /** The installation's cache directory, always granted. */
    readonly cache: string;
}

/** What a machine gives one workload's sandbox. */
export interface WorkloadSandboxOptions {
    /** The Bun executable. */
    readonly executable: string;
    /** The instance's directories. */
    readonly directories: InstanceLayout;
    /** The runner's file below the build directory. */
    readonly runner: string;
    /** The machine's runtime directory, where processes sharing a file meet. */
    readonly runtime: string;
    /** The machine's egress, below which the workload calls addresses. */
    readonly egress: string;
    /** The machine's environment, which granted names pass through from. */
    readonly environment: Readonly<Record<string, string | undefined>>;
    /** Find a command on the machine's path. */
    readonly which: (command: string) => string | undefined;
    /** Whether to restrict workload network connections to public addresses only. */
    readonly isPublicOnly: boolean;
    /** Optional cgroups v2 resource ceiling for Linux sandboxes. */
    readonly sandboxLimits?: SandboxLimits;
}

/** The sandbox a machine runs a workload's Bun process in. */
export class WorkloadSandbox {
    /** What the machine gives the workload's sandbox. */
    readonly machine: WorkloadSandboxOptions;

    /** Create the sandbox of what a machine gives a workload. */
    constructor(machine: WorkloadSandboxOptions) {
        this.machine = machine;
    }

    /** Derive a workload's sandbox options. */
    options(spec: InstanceSpec): SandboxOptions {
        // refuse the abilities the sandbox cannot enforce
        const { machine } = this;
        const { sandbox } = spec;
        const connect = sandbox.network?.connect ?? [];
        if (connect.includes("*")) {
            throw PackageError.of(
                "ABILITY_INVALID",
                "connect ability is invalid: connecting to any host is not enforced by this machine's sandbox, which allows listed hosts only",
                { data: { ability: "network" } },
            );
        }

        // on a public-only server, refuse any listed host that is not a public address
        if (machine.isPublicOnly) {
            for (const entry of connect) {
                const host = connectHost(entry);
                if (!HostAddress.isPublic(host)) {
                    throw PackageError.of(
                        "ABILITY_INVALID",
                        `connect ability is invalid: '${entry}' is not a public address`,
                        { data: { ability: "network" } },
                    );
                }
            }
        }

        // read the granted directories and commands and write the bound resources' files
        const directories = sandbox.files === undefined ? [] : spec.directories;
        const resources = spec.resources.map((resource) => this.#resource(resource));
        const commands = (sandbox.run?.commands ?? []).map((command) => {
            const path = machine.which(command);
            if (path === undefined) {
                throw MachineError.of(
                    "COMMAND_BROKEN",
                    `'${spec.name}' runs '${command}', which this machine lacks`,
                );
            }

            return path;
        });

        // serve the machine on the sandbox's socket, and bind loopback ports only with `server`
        return {
            executable: machine.executable,
            arguments: ["--no-env-file", join(machine.directories.build, machine.runner)],
            directory: machine.directories.build,
            environment: this.#environment(sandbox.env?.names ?? []),
            read: [
                machine.directories.build,
                ...machine.directories.roots,
                ...WorkloadSandbox.#granted(directories, "read"),
                ...commands,
            ],
            write: [
                machine.directories.data,
                machine.directories.cache,
                ...resources.flatMap((resource) => resource.files),
                ...WorkloadSandbox.#granted(directories, "write"),
            ],
            // literal IP:port entries in allowedDomains (our loopback egress) are exempt from resolved-address denial
            network: [new URL(machine.egress).host, ...connect],
            sockets: resources.flatMap((resource) => resource.sockets),
            listening: sandbox.server === undefined ? "denied" : "loopback",
            isPublicOnly: machine.isPublicOnly,
            ...(machine.sandboxLimits === undefined ? {} : { limits: machine.sandboxLimits }),
        };
    }

    /** List the files and sockets a workload opens for a bound resource. */
    #resource(resource: WorkloadResource): {
        readonly files: readonly string[];
        readonly sockets: readonly string[];
    } {
        // pass over a resource without a file
        const { reference } = resource;
        if (
            reference === null ||
            !reference.startsWith("file:") ||
            resource.kind === BucketKind.name
        ) {
            return { files: [], sockets: [] };
        }

        // write the file, its journals and the channels where it meets its other writers
        const path = fileURLToPath(reference);
        const channels = bunSqliteChannels(path).map((channel) =>
            channelFiles(channel, this.machine.runtime),
        );

        return {
            files: [
                path,
                ...SQLITE_SIBLINGS.map((suffix) => `${path}${suffix}`),
                ...channels.flatMap((channel) => [channel.socket, channel.lock]),
            ],
            sockets: channels.map((channel) => channel.socket),
        };
    }

    /** Pass the path, the installation's directories and the granted variables the machine has. */
    #environment(names: readonly string[]): Record<string, string> {
        // pass the granted variables the machine has
        const { directories, environment, runtime } = this.machine;
        const granted: Record<string, string> = {};
        for (const name of names) {
            const value = environment[name];
            if (value !== undefined) {
                granted[name] = value;
            }
        }

        // pass the path and the directories, and run a release's executable as Bun
        const path = environment["PATH"];

        return {
            ...granted,
            BUN_BE_BUN: "1",
            ...(path === undefined ? {} : { PATH: path }),
            HOME: directories.data,
            XDG_DATA_HOME: directories.data,
            XDG_CACHE_HOME: directories.cache,
            XDG_RUNTIME_DIR: runtime,
        };
    }

    /** List the paths of the directories granted with an access. */
    static #granted(
        directories: readonly DirectoryGrant[],
        access: DirectoryGrant["access"],
    ): string[] {
        return directories.flatMap((directory) =>
            directory.access === access ? [directory.path] : [],
        );
    }
}

/** Extract the host name or IP address from a `connect` entry, stripping any `:port`. */
function connectHost(entry: string): string {
    // handle bracketed IPv6 literals with optional port such as `[fd00:ec2::254]:80`
    const bracketed = /^\[([^\]]+)\](?::\d+)?$/u.exec(entry)?.[1];
    if (bracketed !== undefined) {
        return bracketed;
    }

    // strip a single trailing `:port` when the entry is not a bare IPv6 literal
    const firstColon = entry.indexOf(":");
    const lastColon = entry.lastIndexOf(":");

    return firstColon !== -1 && firstColon === lastColon ? entry.slice(0, firstColon) : entry;
}
