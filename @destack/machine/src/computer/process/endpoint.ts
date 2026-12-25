import type { SelectRecord } from "@destack/db";
import { join } from "node:path";
import type { PackageId } from "@destack/package";
import { Format, schema } from "@destack/schema";
import { type Package, PackageMount } from "@destack/object";
import { Health, type HealthState } from "@destack/object/server";
import { PARTITION_PARAMETER } from "@destack/object/workload/start";
import {
    type Bookmark,
    type ClientOptions,
    ObjectConnection,
    ObjectCollection,
} from "@destack/object/client";
import { abortable, type Environment, FileSystemError } from "@destack/environment";
import machinePackage from "../../package.ts";
import { MachineError } from "../../error/index.ts";
import { Failure } from "@destack/error";
import type { computer } from "../device/object/index.ts";
import { type OpenScenarioOptions, ScenarioPreview } from "../scenarios.ts";

export { type OpenScenarioOptions, ScenarioPreview };

/** The format of the file a running machine publishes its endpoint in. */
export const ENDPOINT_FORMAT = new Format("@destack/machine", "endpoint", {
    current: 1,
    oldest: 1,
});

/** The file a running machine publishes its endpoint in, within its directory. */
export const ENDPOINT_FILE = "machine.json";

/** The file a running machine locks, within its directory. */
export const LOCK_FILE = "machine.lock";

/** The loopback endpoint of one machine process, read without a later release's fields. */
export const LoopbackEndpoint = schema
    .object({
        /** The file's format. */
        format: ENDPOINT_FORMAT.field(),
        /** The IPv4 loopback port the machine mounts its packages at. */
        port: schema.number().int().min(1).max(65535),
        /** The owner's credential, replaced after each restart. */
        token: schema.string().regex(/^[0-9a-f]{64}$/u),
        /** The machine the process runs, whose identifier its computer record has. */
        machine: schema.identifier("machine"),
        /** The computer's device, whose partition stores its computer record. */
        device: schema.identifier("device"),
    })
    .strip();

/** The authenticated loopback endpoint one machine process publishes. */
export type LoopbackEndpoint = schema.Infer<typeof LoopbackEndpoint>;

/** The owner's loopback connection to the machine running in a state directory. */
export class Loopback {
    /** The machine's state directory, where it publishes its endpoint. */
    readonly directory: string;
    /** The environment reading the endpoint and sending requests. */
    readonly environment: Environment<"files">;
    /** The positions the owner's calls saw, which later calls wait for. */
    readonly bookmark: Bookmark;

    /** Connect to the machine of a state directory. */
    constructor(directory: string, environment: Environment<"files">, bookmark: Bookmark) {
        this.directory = directory;
        this.environment = environment;
        this.bookmark = bookmark;
    }

    /** Probe the machine's readiness until it is up or a deadline passes. */
    async probe(deadline: number): Promise<HealthState> {
        // ask again after each pause the starting machine asks for
        const { port } = await this.read();
        const { clock, network } = this.environment;
        const send = () => network.fetch(new Request(`http://127.0.0.1:${port}/readyz`));

        return await Health.poll(send, clock, deadline);
    }

    /** Read the current endpoint without creating or repairing machine state. */
    async read(): Promise<LoopbackEndpoint> {
        // read the published file
        let text: string;
        try {
            text = await this.environment.files.readTextFile(join(this.directory, ENDPOINT_FILE));
        } catch (cause) {
            if (FileSystemError.is(cause, "FILE_NOT_FOUND")) {
                throw MachineError.of(
                    "MACHINE_UNAVAILABLE",
                    "the Destack machine is unavailable: not running",
                    {
                        cause,
                    },
                );
            }
            throw cause;
        }

        // read the endpoint, or why the file states none this code reads
        let detail: string;
        try {
            const endpoint = LoopbackEndpoint.safeParse(JSON.parse(text));
            if (endpoint.success) {
                return endpoint.data;
            }
            detail = endpoint.error.issues.map((issue) => issue.message).join(", ");
        } catch {
            detail = "not JSON";
        }

        // report corrupt discovery and another format separately from a stopped machine
        throw MachineError.of(
            "ENDPOINT_INVALID",
            `the local machine endpoint is invalid: ${detail}`,
        );
    }

    /** Create a client of a package the machine mounts on loopback, as its owner. */
    connect<Target extends Package>(target: Target) {
        return ObjectCollection.http(target, this.options(target.id), this.environment);
    }

    /** Read the client options of a package the machine mounts on loopback, as its owner. */
    options(packageId: PackageId): ClientOptions {
        return {
            url: `http://127.0.0.1${PackageMount.path(packageId)}`,
            fetch: (request, options) => this.#send(request, options),
            bookmark: this.bookmark,
        };
    }

    /** Connect to the store below a loopback path as the owner, in a partition when named. */
    connection(path: string, scope: string | undefined, partition?: string): ObjectConnection {
        // open at the running machine's current port, the partition in the URL as an opening sends no header
        const located = async () => {
            // address the path at the current port, naming the partition
            const { url } = await this.#address(new Request(`http://127.0.0.1${path}`));
            const opened = new URL(ObjectConnection.url(url));
            if (partition !== undefined) {
                opened.searchParams.set(PARTITION_PARAMETER, partition);
            }

            return opened.href;
        };

        return ObjectConnection.open({
            ...(scope === undefined ? {} : { scope }),
            locate: located,
            authorize: (request) => this.#address(request),
            environment: this.environment,
        });
    }

    /** Read the computer the running machine records, until the caller's signal aborts. */
    async computer(signal?: AbortSignal): Promise<SelectRecord<typeof computer.table>> {
        // read it until the caller's signal aborts, as ObjectQuery.watch waits
        const { machine, device } = await this.read();
        const read = this.connect(machinePackage).computer.get({ scope: device, id: machine });

        return await abortable(read, signal ?? new AbortController().signal);
    }

    /** Ask the running machine to stop. */
    async stop(): Promise<void> {
        const { machine, device } = await this.read();
        await this.connect(machinePackage).computer.stop({
            deviceId: device,
            id: machine,
        });
    }

    /** Send a request to the running machine as its owner. */
    fetch(request: Request): Promise<Response> {
        return this.#send(request, undefined);
    }

    /** Read the WebSocket endpoint of the machine's warm headless Chromium. */
    async browser(): Promise<{ readonly endpoint: string }> {
        const response = await this.#devJson("POST", "/__dev/browser");

        return schema.object({ endpoint: schema.string() }).parse(response);
    }

    /** Open or refresh a package's scenario preview on the running machine. */
    async openScenarios(options: OpenScenarioOptions): Promise<ScenarioPreview> {
        const response = await this.#devJson("POST", "/__dev/scenarios/open", options);

        return ScenarioPreview.parse(response);
    }

    /** List all active scenario previews on the running machine. */
    async listScenarios(): Promise<readonly ScenarioPreview[]> {
        const response = await this.#devJson("GET", "/__dev/scenarios");

        return schema.object({ entries: schema.array(ScenarioPreview) }).parse(response).entries;
    }

    /** Stop one package's warm scenario server, or all of them when directory is absent. */
    async stopScenarios(directory?: string): Promise<readonly string[]> {
        const response = await this.#devJson(
            "POST",
            "/__dev/scenarios/stop",
            directory === undefined ? {} : { directory },
        );

        return schema.object({ stopped: schema.array(schema.string()) }).parse(response).stopped;
    }

    /** Call an authenticated local development endpoint and parse its JSON response. */
    async #devJson(method: "GET" | "POST", path: string, body?: unknown): Promise<unknown> {
        // send the authenticated loopback request and parse its JSON payload
        const request = new Request(`http://127.0.0.1${path}`, {
            method,
            ...(body === undefined
                ? {}
                : {
                      headers: { "content-type": "application/json" },
                      body: JSON.stringify(body),
                  }),
        });
        const response = await this.#send(request, undefined);
        if (!response.ok) {
            const text = await response.text();
            throw MachineError.of(
                "MACHINE_UNAVAILABLE",
                `development endpoint '${path}' is unavailable: returned '${response.status}' ('${text}')`,
            );
        }

        return await response.json();
    }

    /** Address a request to the running machine's current port with its current credential. */
    async #address(request: Request): Promise<Request> {
        // read the endpoint and credential together after any restart
        const current = await this.read();
        const url = new URL(request.url);
        url.port = String(current.port);
        const headers = new Headers(request.headers);
        headers.set("authorization", `Bearer ${current.token}`);

        return new Request(url.href, { headers });
    }

    /** Send a request to the running machine's current port with its current credential. */
    async #send(request: Request, options: RequestInit | undefined): Promise<Response> {
        // pass cancellation and refuse redirects with the owner's credential
        const addressed = await this.#address(request);
        try {
            return await this.environment.network.fetch(
                new Request(addressed.url, {
                    ...options,
                    method: request.method,
                    headers: addressed.headers,
                    body: request.body,
                    redirect: "error",
                    signal: request.signal,
                }),
            );
        } catch (error) {
            // refuse a call nothing listens for, or whose connection the machine closed, as a stopped machine
            if (Failure.isUnavailable(error)) {
                throw MachineError.of(
                    "MACHINE_UNAVAILABLE",
                    "the local machine is unavailable: cannot be reached",
                    {
                        cause: error,
                    },
                );
            }
            throw error;
        }
    }
}
