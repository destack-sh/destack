import type { SelectRecord } from "@destack/db";
import { join } from "node:path";
import type { PackageId } from "@destack/package";
import { present, schema } from "@destack/schema";
import { CallError, type Package, PackageMount } from "@destack/object";
import { PARTITION_PARAMETER } from "@destack/object/workload";
import {
    type Bookmark,
    type ClientOptions,
    ObjectConnection,
    ObjectCollection,
} from "@destack/object/client";
import { abortable, type Environment, FileSystemError, JsonLines } from "@destack/environment";
import machinePackage from "../../package.ts";
import { MachineError } from "../../error/index.ts";
import { Failure } from "@destack/error";
import type { computer } from "../device/object/index.ts";
import {
    COMMAND_PATH,
    type CommandLineAnswer,
    type CommandLineCall,
    CommandLineEvent,
} from "../server/line.ts";

/** The file a running machine publishes its endpoint in, within its directory. */
export const ENDPOINT_FILE = "machine.json";

/** How long a status read may take, in milliseconds: a loopback round trip under load. */
const STATUS_TIMEOUT_MILLISECONDS = 3000;

/** The file a running machine locks, within its directory. */
export const LOCK_FILE = "machine.lock";

/** The authenticated loopback endpoint one machine process publishes. */
export const LoopbackEndpoint = schema.object({
    /** The IPv4 loopback port the machine mounts its packages at. */
    port: schema.number().int().min(1).max(65535),
    /** The owner's credential, replaced after each restart. */
    token: schema.string().regex(/^[0-9a-f]{64}$/u),
    /** The machine the process runs, whose identifier its computer record has. */
    machine: schema.identifier("machine"),
    /** The computer's device, whose partition stores its computer record. */
    device: schema.identifier("device"),
});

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

        // report corrupt discovery separately from a stopped machine
        try {
            return LoopbackEndpoint.parse(JSON.parse(text));
        } catch (cause) {
            throw MachineError.of(
                "ENDPOINT_INVALID",
                "the local machine endpoint is invalid: not a loopback endpoint",
                {
                    cause,
                },
            );
        }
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

    /** Read the computer the running machine records, failing once it does not answer in time. */
    async computer(): Promise<SelectRecord<typeof computer.table>> {
        const { machine, device } = await this.read();
        const signal = this.environment.clock.timeout(STATUS_TIMEOUT_MILLISECONDS);

        return abortable(
            this.connect(machinePackage).computer.get({ scope: device, id: machine }),
            signal,
            () => signal.reason,
        );
    }

    /** Ask the running machine to stop. */
    async stop(): Promise<void> {
        const { machine, device } = await this.read();
        await this.connect(machinePackage).computer.stop({
            deviceId: device,
            id: machine,
        });
    }

    /** Start a command line on the running machine as its owner, answering its events in order. */
    async command(call: CommandLineCall): Promise<AsyncGenerator<CommandLineEvent>> {
        // send the call, refusing a machine that does not run it
        const response = await this.fetch(
            new Request(`http://127.0.0.1${COMMAND_PATH}`, {
                method: "POST",
                headers: { "content-type": "application/json" },
                body: JSON.stringify(call),
            }),
        );
        if (!response.ok) {
            throw await Loopback.#refusal(response);
        }

        return Loopback.#events(present(response.body, "the command's events"));
    }

    /** Give a command line running on the machine its input, ending it with an empty chunk. */
    async input(id: string, bytes: Uint8Array<ArrayBuffer>): Promise<void> {
        // send the bytes, refusing a machine that does not take them
        const response = await this.fetch(
            new Request(`http://127.0.0.1${COMMAND_PATH}/${id}`, { method: "POST", body: bytes }),
        );
        if (!response.ok) {
            throw await Loopback.#refusal(response);
        }
    }

    /** Answer a command line's question about its client's files, by the question's number. */
    async answer(id: string, request: number, answer: CommandLineAnswer): Promise<void> {
        // send the answer, refusing a machine that does not take it
        const response = await this.fetch(
            new Request(`http://127.0.0.1${COMMAND_PATH}/${id}/${request}`, {
                method: "POST",
                headers: { "content-type": "application/json" },
                body: JSON.stringify(answer),
            }),
        );
        if (!response.ok) {
            throw await Loopback.#refusal(response);
        }
    }

    /** Send a request to the running machine as its owner. */
    fetch(request: Request): Promise<Response> {
        return this.#send(request, undefined);
    }

    /** Read a command line's events until its exit, refusing a stream that ends before it. */
    static async *#events(
        body: ReadableStream<Uint8Array<ArrayBuffer>>,
    ): AsyncGenerator<CommandLineEvent> {
        // read each event, ending at the exit
        for await (const line of JsonLines.read(body)) {
            const event = CommandLineEvent.parse(line);
            yield event;
            if (event.kind === "exit") {
                return;
            }
        }

        // refuse a stream that ends before the command exits
        throw MachineError.of("COMMAND_BROKEN", "command line is broken: ended without its exit");
    }

    /** Read a command line's refusal as the call error it is. */
    static async #refusal(response: Response): Promise<Error> {
        const body: unknown = await response.json();

        return (
            CallError.fromJson(body) ??
            MachineError.of(
                "COMMAND_BROKEN",
                `command line is broken: the machine answered ${response.status}`,
            )
        );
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
