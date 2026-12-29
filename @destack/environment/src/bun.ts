import { Clock } from "./clock/clock.ts";
import { NativeCrypto } from "./crypto/native.ts";
import { AsyncLocalStorageContextManager } from "@opentelemetry/context-async-hooks";
import { Environment, type HostCapability } from "./environment/environment.ts";
import { Telemetry } from "./telemetry/telemetry.ts";
import { WorkerHost } from "./worker/worker.ts";
import { BunFileSystem } from "./file/bun.ts";
import { BunHost } from "./host/bun.ts";
import { BunProcess } from "./process/bun.ts";
import { BunNetwork } from "./network/bun.ts";
import { BunServer } from "./server/bun.ts";
import { ProcessOpener } from "./opener/opener.ts";

export { createDurably } from "./file/durable.ts";
export { WorkingFileSystem } from "./file/working.ts";

/** The system's environment on Bun, built on its first read. */
let system: ReturnType<typeof buildSystem> | undefined;

/** The environment on Bun: the base and the host's capabilities. */
export type BunEnvironment = Environment<HostCapability>;

/** Environments on Bun. */
export const BunEnvironment = {
    /** The system's base and the server capabilities, on the machine Bun runs on. */
    get system(): ReturnType<typeof buildSystem> {
        system ??= buildSystem();

        return system;
    },
};

/** Build the system's environment on Bun, its context manager enabled. */
function buildSystem() {
    // build the process, the telemetry and the host, the network and server traced on the telemetry
    const process = new BunProcess();
    const telemetry = Telemetry.none(Clock.system, new AsyncLocalStorageContextManager().enable());
    const host = BunHost.read();

    // compose Bun's host effects, then instrument their boundaries
    const environment = {
        ...Environment.system,
        crypto: NativeCrypto,
        network: new BunNetwork(process.variables),
        telemetry,
        files: new BunFileSystem(),
        process,
        server: BunServer,
        host,
        opener: new ProcessOpener(process, host.os),
        workers: WorkerHost.system,
    } satisfies Environment<HostCapability>;

    return Environment.instrument(environment, telemetry);
}

export * from "./file/bun.ts";
export * from "./file/lock/lock.ts";
export * from "./host/bun.ts";
export * from "./process/bun.ts";
export * from "./server/bun.ts";
export * from "./crypto/native.ts";
export * from "./network/bun.ts";
