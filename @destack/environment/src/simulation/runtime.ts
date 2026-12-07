import type { Compression } from "../compression/compression.ts";
import type { Crypto } from "../crypto/crypto.ts";
import type { FileSystem } from "../file/file.ts";
import type { Network } from "../network/network.ts";
import type { ProcessOptions } from "../process/simulated.ts";
import type { Process } from "../process/process.ts";
import type { Random } from "../random/random.ts";
import type { Scheduler } from "../scheduler/scheduler.ts";
import type { Server } from "../server/server.ts";

/** The runtime a simulation runs on, such as Bun or a page: its crypto, files and processes. */
export interface SimulationRuntime {
    /** The WebCrypto operations every node runs. */
    readonly crypto: Crypto;
    /** The compression every node runs. */
    readonly compression: Compression;
    /** The host's own network, which reaches host processes. */
    readonly network: Network;
    /** The host's server, which publishes a node's listener on the host. */
    readonly server: Server;
    /** Open a world's root and its home by the world's name. */
    readonly open: (name: string) => { readonly root: string; readonly home: string };
    /** Remove a world's root and everything below it. */
    readonly remove: (root: string) => Promise<void>;
    /** Open the host's files below a world's root, released once a node crashes. */
    readonly files: (root: string, scheduler: Scheduler, random: Random) => SimulationFiles;
    /** The host's process, which starts children and loads modules, absent in a page. */
    readonly host: Process | undefined;
    /** Find a command on a search path, on the host's files. */
    readonly which: (command: string, path: string | undefined) => string | undefined;
    /** Read the process a node runs as without another. */
    readonly process: (root: string, home: string) => ProcessOptions;
    /** Bridge host processes into a world's network through a proxy below its root. */
    readonly bridge: (
        root: string,
        fetch: (request: Request) => Promise<Response>,
    ) => SimulationBridge;
}

/** A proxy that host processes reach a world's network through. */
export interface SimulationBridge {
    /** The variables a host process reaches the world with. */
    readonly variables: Readonly<Record<string, string>>;
    /** Stop the proxy. */
    readonly close: () => void;
}

/** A node's files on a runtime's host, released once the node crashes. */
export type SimulationFiles = FileSystem & {
    /** Release the node's open files and locks. */
    readonly release: () => Promise<void>;
};
