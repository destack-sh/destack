import { mkdirSync, realpathSync } from "node:fs";
import { rm } from "node:fs/promises";
import { join } from "node:path";
import { SimulatedCompression } from "../compression/simulated.ts";
import { NativeCrypto } from "../crypto/native.ts";
import { BunFileSystem } from "../file/bun.ts";
import { SimulatedFileSystem } from "../file/simulated.ts";
import { BunNetwork } from "../network/bun.ts";
import { BunProcess } from "../process/bun.ts";
import type { ProcessOptions } from "../process/simulated.ts";
import type { Random } from "../random/random.ts";
import type { Scheduler } from "../scheduler/scheduler.ts";
import { BunServer } from "../server/bun.ts";
import { HostBridge } from "./bridge.ts";
import type { SimulationRuntime } from "./runtime.ts";

/** The directory of simulation roots: a 56-byte root and 38-byte socket fit a 104-byte sun_path. */
const ROOT_DIRECTORY = "/tmp";

/** The name every simulation root starts with. */
const ROOT_NAME = "destack-simulation-";

/** The prefix of this process's simulation roots, each named after the process that owns it. */
const ROOT_PREFIX = BunFileSystem.owned(ROOT_NAME);

/** The runtime every node runs on unless the simulation gives another process: a fixed build. */
const RUNTIME = { revision: "0".repeat(40), isStandalone: false } as const;

/** Bun running simulations: roots below the temporary directory, native hashes and zlib. */
export class BunSimulationRuntime implements SimulationRuntime {
    /** The WebCrypto operations every node runs, hashing with the native hash. */
    readonly crypto = NativeCrypto;
    /** The compression every node runs, whole inputs at once with zlib. */
    readonly compression = SimulatedCompression;
    /** The host's own network, which reaches host processes through Unix sockets. */
    readonly network = new BunNetwork({});
    /** The host's server. */
    readonly server = BunServer;
    /** The host's process. */
    readonly host = new BunProcess();
    /** Whether the roots of ended processes were removed, once before this process's first root. */
    #isPruned = false;

    /** Find a command on a search path, on the host's files. */
    which(command: string, path: string | undefined): string | undefined {
        return BunProcess.which(command, path);
    }

    /** Open a world's root and home below the temporary directory. */
    open(name: string): { readonly root: string; readonly home: string } {
        // remove the roots of ended processes once
        if (!this.#isPruned) {
            this.#isPruned = true;
            BunFileSystem.prune(ROOT_NAME, realpathSync(ROOT_DIRECTORY));
        }

        // make the root and its home
        const root = join(realpathSync(ROOT_DIRECTORY), `${ROOT_PREFIX}${name}`);
        const home = join(root, "home");
        mkdirSync(home, { recursive: true });

        return { root, home };
    }

    /** Remove a world's root. */
    async remove(root: string): Promise<void> {
        await rm(root, { recursive: true, force: true });
    }

    /** Open the host's files below a world's root. */
    files(root: string, scheduler: Scheduler, random: Random): SimulatedFileSystem {
        return new SimulatedFileSystem(root, scheduler, random);
    }

    /** Read the process a node runs as without another, with the host's paths and executable. */
    process(root: string, home: string): ProcessOptions {
        // take the host's search path, refusing a host without one
        const { host } = this;
        const { PATH, DESTACK_VERSION } = host.variables;
        if (PATH === undefined) {
            throw new TypeError("the host process has no PATH");
        }

        // put the home and the working directory in the world's root
        return {
            arguments: [],
            variables: {
                PATH,
                HOME: home,
                // run source at the version the host gives
                ...(DESTACK_VERSION === undefined ? {} : { DESTACK_VERSION }),
            },
            workingDirectory: root,
            id: 1,
            userId: host.userId,
            executable: host.executable,
            script: host.script,
            runtime: RUNTIME,
        };
    }

    /** Bridge host processes into a world's network through a proxy below its root. */
    bridge(root: string, fetch: (request: Request) => Promise<Response>): HostBridge {
        return new HostBridge(join(root, "bridge"), fetch);
    }
}
