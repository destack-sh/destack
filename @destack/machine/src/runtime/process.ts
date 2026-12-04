import type { Identifier } from "@destack/schema";
import { InstallationError } from "@destack/installation/error";
import { PROCESS_RUNTIME } from "@destack/installation/object";
import type { InstanceExit, InstanceSpec, Runtime } from "./runtime.ts";

/** The machine's own process, which serves the deployments of the servers its store runs. */
export class ProcessRuntime implements Runtime {
    /** The runtime of deployments served in process. */
    readonly name = PROCESS_RUNTIME;
    /** The instances served in process, by instance. */
    readonly #running = new Map<Identifier<"instance">, InstanceSpec>();

    /** Record an instance served, as the machine's store serves the server already. */
    async start(spec: InstanceSpec): Promise<void> {
        this.#running.set(spec.instanceId, spec);
    }

    /** Record an instance stopped, as the store stops serving its revision. */
    async stop(instanceId: Identifier<"instance">): Promise<void> {
        this.#running.delete(instanceId);
    }

    /** Report whether an instance serves in process now. */
    isRunning(instanceId: Identifier<"instance">): boolean {
        return this.#running.has(instanceId);
    }

    /** Wait forever, as an in-process server ends only when asked. */
    exited(): Promise<InstanceExit> {
        return new Promise(() => {});
    }

    /** Identify no instance, since in-process servers have no instance secret. */
    identify(): undefined {
        return undefined;
    }

    /** Refuse forwarding a request, which the machine's store serves without a runtime. */
    async fetch(instanceId: Identifier<"instance">): Promise<Response> {
        throw InstallationError.of(
            "PROCESS_UNSUPPORTED",
            `fetching from instance '${instanceId}' is not supported: it serves in the machine's store, which answers its requests`,
        );
    }

    /** Refuse a call, which runs package code in a server runtime the machine sandboxes. */
    async call(): Promise<never> {
        throw InstallationError.of(
            "PROCESS_UNSUPPORTED",
            "package code in the machine's process is not supported",
        );
    }

    /** Refuse a delivery, which the machine's store hands its in-process server itself. */
    async deliver(instanceId: Identifier<"instance">): Promise<Response> {
        throw InstallationError.of(
            "PROCESS_UNSUPPORTED",
            `delivering to instance '${instanceId}' is not supported: it serves in the machine's store, which takes its deliveries`,
        );
    }
}
