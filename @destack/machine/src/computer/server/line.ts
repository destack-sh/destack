import {
    type Environment,
    type Input,
    JsonLines,
    type Output,
    type Process,
    type Signal,
} from "@destack/environment";
import type { Device } from "../device/device.ts";
import { present, schema } from "@destack/schema";
import type { Authenticator } from "../device/authentication/authenticator.ts";
import { MachineError } from "../../error/error.ts";
import machinePackage from "../../package.ts";

/** The environment a command runs in: the computer's, with the command's process. */
export type CommandLineHost = Environment<"files" | "process" | "host" | "opener" | "server">;

/** Run a command line on a device in an environment, answering its exit code, as the cli does. */
export type CommandLineRunner = (
    words: readonly string[],
    open: () => Promise<Device>,
    environment: CommandLineHost,
) => Promise<number>;

/** The loopback path the owner's command lines run on the machine through. */
export const COMMAND_PATH = "/.destack/command";

/** The client's terminal, which the command writes for as it would there. */
export const CommandLineTerminal = schema.object({
    /** Whether the client's standard input is a terminal. */
    isInput: schema.boolean(),
    /** Whether the client's standard output is a terminal. */
    isOutput: schema.boolean(),
    /** Whether the client's standard error is a terminal. */
    isError: schema.boolean(),
    /** The terminal's width in characters, absent without one. */
    columns: schema.number().int().positive().nullable(),
    /** The terminal's height in lines, absent without one. */
    rows: schema.number().int().positive().nullable(),
});

/** The client's terminal. */
export type CommandLineTerminal = schema.Infer<typeof CommandLineTerminal>;

/** A command line a client runs on the machine, as the client typed it. */
export const CommandLineCall = schema.object({
    /** The client's identifier of the command, which its input names. */
    id: schema.uuid(),
    /** The words after the program's name. */
    words: schema.array(schema.string()),
    /** The client's working directory. */
    directory: schema.string().min(1),
    /** The client's environment variables the command reads. */
    variables: schema.record(schema.string(), schema.string()),
    /** The client's terminal. */
    terminal: CommandLineTerminal,
});

/** A command line a client runs on the machine, as the client typed it. */
export type CommandLineCall = schema.Infer<typeof CommandLineCall>;

/** One event of a command line running on the machine, in the order its client takes them. */
export const CommandLineEvent = schema.discriminatedUnion("kind", [
    /** Text the command wrote to its standard output or error. */
    schema.object({
        kind: schema.literal("output"),
        stream: schema.enum(["stdout", "stderr"]),
        text: schema.string(),
    }),
    /** A switch of the client's terminal input to keys one at a time, or back to lines. */
    schema.object({ kind: schema.literal("raw"), isRaw: schema.boolean() }),
    /** A URL to open in the client's default application. */
    schema.object({ kind: schema.literal("open"), url: schema.string() }),
    /** The command's end, with its exit code. */
    schema.object({ kind: schema.literal("exit"), code: schema.number().int() }),
]);

/** One event of a command line running on the machine. */
export type CommandLineEvent = schema.Infer<typeof CommandLineEvent>;

/** The owner's command lines on the machine, each streaming its events back to its client. */
export class CommandLineServer {
    /** Run a command line, as the program's command line does. */
    readonly run: CommandLineRunner;
    /** The machine's device, which the command lines open. */
    readonly device: Device;
    /** The computer's environment, which the command lines run in. */
    readonly environment: CommandLineHost;
    /** The authenticator telling the owner on this computer from other callers. */
    readonly authenticator: Pick<Authenticator, "authenticate">;
    /** The running command lines, by their client's identifier. */
    readonly #running = new Map<string, CommandLineProcess>();

    /** Serve the owner's command lines on a device in the computer's environment. */
    constructor(
        fields: Pick<CommandLineServer, "run" | "device" | "environment" | "authenticator">,
    ) {
        // take the runner, the device, the environment and the authenticator
        this.run = fields.run;
        this.device = fields.device;
        this.environment = fields.environment;
        this.authenticator = fields.authenticator;
    }

    /** Refuse each command line, on a machine that runs no program's command line. */
    static readonly refuse: CommandLineRunner = () =>
        Promise.reject(
            MachineError.of(
                "COMMAND_LINE_REQUIRED",
                "command line is required: the machine runs none",
            ),
        );

    /** Run the command line a request sends, or take its input, refusing anyone but the owner. */
    async fetch(request: Request): Promise<Response> {
        // refuse anyone but the owner on this computer
        const verified = await this.authenticator.authenticate(request, machinePackage.id);
        if (verified?.credential.kind !== "local") {
            throw MachineError.of(
                "COMMAND_UNAUTHENTICATED",
                "authentication required: only the owner on this computer runs a command line",
            );
        }

        // run a new command line, or give a running one its input
        const { pathname } = new URL(request.url);

        return pathname === COMMAND_PATH
            ? this.#start(CommandLineCall.parse(await request.json()))
            : this.#input(pathname.slice(COMMAND_PATH.length + 1), await request.bytes());
    }

    /** Run a command line, streaming its events as JSON lines until it exits. */
    #start(call: CommandLineCall): Response {
        // NOTE #Security: run as the device's current login, as the owner is the one loopback client;
        //  a computer serving several people needs the call to name its login
        const encoder = new TextEncoder();
        let process: CommandLineProcess | undefined;
        const body = new ReadableStream<Uint8Array<ArrayBuffer>>({
            start: async (controller) => {
                // send each event as one JSON line, keeping the command for its input
                const send = (event: CommandLineEvent) =>
                    controller.enqueue(encoder.encode(`${JSON.stringify(event)}\n`));
                process = new CommandLineProcess(this.environment.process, call, send);
                this.#running.set(call.id, process);

                // run it with the client's process and opener
                const opener = { openUrl: async (url: string) => send({ kind: "open", url }) };
                const environment = { ...this.environment, process, opener };
                try {
                    const code = await this.run(
                        call.words,
                        () => Promise.resolve(this.device),
                        environment,
                    );
                    send({ kind: "exit", code });
                    controller.close();
                }
                // fail the stream once the runner itself fails
                catch (error) {
                    controller.error(error);
                }
                // forget it once it ended
                finally {
                    this.#running.delete(call.id);
                }
            },
            // interrupt the command once its client left, as Ctrl-C does
            cancel: () => process?.signal("SIGINT"),
        });

        return new Response(body, { headers: { "content-type": JsonLines.type } });
    }

    /** Give a running command line its client's input, ending it with an empty one. */
    #input(id: string, bytes: Uint8Array): Response {
        // refuse a command that is not running
        const process = this.#running.get(id);
        if (process === undefined) {
            throw MachineError.of("COMMAND_NOT_FOUND", `command '${id}' not found`);
        }

        // take the bytes, or the input's end
        process.input(bytes);

        return new Response(null, { status: 204 });
    }
}

/** The process of one command a client runs on the machine: its words, directory and output. */
export class CommandLineProcess implements Process {
    /** The machine's process, which runs the command's children. */
    readonly source: Process;
    /** The command line the client sent. */
    readonly call: CommandLineCall;
    /** The standard input, which the client's input feeds. */
    readonly stdin: Input;
    /** The standard output, sent to the client. */
    readonly stdout: CommandLineOutput;
    /** The standard error, sent to the client. */
    readonly stderr: CommandLineOutput;
    /** The feed of the standard input. */
    readonly #input: ReadableStreamDefaultController<Uint8Array>;
    /** Whether the client ended the input. */
    #isInputEnded = false;
    /** The listeners of each signal the client sends. */
    readonly #listeners = new Map<Signal, Set<() => void>>();
    /** The exit code the command ends with, absent while it runs. */
    exitCode: number | undefined;

    /** Run a client's command line in the machine's process. */
    constructor(source: Process, call: CommandLineCall, send: (event: CommandLineEvent) => void) {
        // take the call
        this.source = source;
        this.call = call;
        this.exitCode = undefined;

        // read the client's input, switching its terminal's mode through the client
        const { terminal } = call;
        let feed: ReadableStreamDefaultController<Uint8Array> | undefined;
        const readable = new ReadableStream<Uint8Array>({
            start: (controller) => (feed = controller),
        });
        this.#input = present(feed, "the input's feed");
        this.stdin = {
            readable,
            isTerminal: terminal.isInput,
            setRawMode: (isRaw) => {
                if (!terminal.isInput) {
                    throw MachineError.of(
                        "TERMINAL_REQUIRED",
                        "terminal is required: the client's input is a pipe",
                    );
                }
                send({ kind: "raw", isRaw });
            },
        };

        // write to the client's outputs as its terminal is
        this.stdout = new CommandLineOutput("stdout", terminal.isOutput, terminal, send);
        this.stderr = new CommandLineOutput("stderr", terminal.isError, terminal, send);
    }

    /** The words after the program's name. */
    get arguments(): Process["arguments"] {
        return this.call.words;
    }

    /** The client's environment variables. */
    get variables(): Process["variables"] {
        return this.call.variables;
    }

    /** The client's working directory. */
    get workingDirectory(): string {
        return this.call.directory;
    }

    /** The machine's process identifier. */
    get id(): number {
        return this.source.id;
    }

    /** The user the machine runs as. */
    get userId(): number | undefined {
        return this.source.userId;
    }

    /** The machine's executable. */
    get executable(): string {
        return this.source.executable;
    }

    /** The machine's program. */
    get script(): string {
        return this.source.script;
    }

    /** The machine's runtime. */
    get runtime(): Process["runtime"] {
        return this.source.runtime;
    }

    /** The machine's module loader. */
    get loader(): Process["loader"] {
        return this.source.loader;
    }

    /** The machine's channel to its parent. */
    get parent(): Process["parent"] {
        return this.source.parent;
    }

    /** Find a command on the machine's search path. */
    readonly which: Process["which"] = (command) => this.source.which(command);

    /** Report whether the machine's loader finds a shared library. */
    readonly hasLibrary: Process["hasLibrary"] = (name) => this.source.hasLibrary(name);

    /** Listen to the signals the client sends, as the machine's own are not the command's. */
    readonly on: Process["on"] = (signal, listener) => {
        // add the listener until its subscription disposes
        const listeners = this.#listeners.get(signal) ?? new Set();
        listeners.add(listener);
        this.#listeners.set(signal, listeners);

        return { [Symbol.dispose]: () => listeners.delete(listener) };
    };

    /** Take the client's input, ending it with an empty chunk. */
    input(bytes: Uint8Array): void {
        // refuse input after its end
        if (this.#isInputEnded) {
            throw MachineError.of("COMMAND_INPUT_INVALID", "command input is invalid: it ended");
        }
        // end the input on an empty chunk
        else if (bytes.byteLength === 0) {
            this.#isInputEnded = true;
            this.#input.close();
        }
        // feed the bytes
        else {
            this.#input.enqueue(bytes);
        }
    }

    /** Call the listeners of a signal the client sent. */
    signal(signal: Signal): void {
        for (const listener of this.#listeners.get(signal) ?? []) {
            listener();
        }
    }

    /** Send a signal to a process through the machine. */
    readonly kill: Process["kill"] = (id, signal) => this.source.kill(id, signal);

    /** Listen to the machine's uncaught failures. */
    readonly onFailure: Process["onFailure"] = (listener) => this.source.onFailure(listener);

    /** Read the machine's CPU time. */
    readonly usage: Process["usage"] = () => this.source.usage();

    /** Read the machine's available memory. */
    readonly availableMemory: Process["availableMemory"] = () => this.source.availableMemory();

    /** Read how many threads the machine may run at once. */
    readonly availableParallelism: Process["availableParallelism"] = () =>
        this.source.availableParallelism();

    /** Refuse to end the machine for a command, which answers its exit code instead. */
    readonly exit: Process["exit"] = (code) => {
        throw MachineError.of(
            "EXIT_INVALID",
            `exit with code ${code ?? 0} is invalid: a command on the machine answers its code`,
        );
    };

    /** Start a child in the client's directory unless the command gives another. */
    readonly spawn: Process["spawn"] = (command, options) =>
        this.source.spawn(command, { workingDirectory: this.call.directory, ...options });

    /** Run a child to completion in the client's directory unless the command gives another. */
    readonly run: Process["run"] = (command, options) =>
        this.source.run(command, { workingDirectory: this.call.directory, ...options });

    /** Start a child with a channel in the client's directory unless the command gives another. */
    readonly fork: Process["fork"] = (command, options) =>
        this.source.fork(command, { workingDirectory: this.call.directory, ...options });
}

/** A command's standard output or error, sent to its client as it writes. */
export class CommandLineOutput implements Output {
    /** The stream it writes. */
    readonly stream: "stdout" | "stderr";
    /** Send an event to the command's client. */
    readonly #send: (event: CommandLineEvent) => void;
    /** The decoder of written bytes, which keeps a character split across writes. */
    readonly #decoder = new TextDecoder();
    /** Whether the client's stream is a terminal. */
    readonly isTerminal: boolean;
    /** The client's terminal width, absent without a terminal. */
    readonly columns: number | undefined;
    /** The client's terminal height, absent without a terminal. */
    readonly rows: number | undefined;

    /** Write a stream to a command's client, as its terminal is. */
    constructor(
        stream: "stdout" | "stderr",
        isTerminal: boolean,
        terminal: CommandLineTerminal,
        send: (event: CommandLineEvent) => void,
    ) {
        // take the stream and its terminal's size
        this.stream = stream;
        this.#send = send;
        this.isTerminal = isTerminal;
        this.columns = isTerminal ? (terminal.columns ?? undefined) : undefined;
        this.rows = isTerminal ? (terminal.rows ?? undefined) : undefined;
    }

    /** Write text or bytes at once. */
    readonly writeSync: Output["writeSync"] = (chunk) => {
        // send the text, keeping a character split across writes for the next
        const text =
            typeof chunk === "string" ? chunk : this.#decoder.decode(chunk, { stream: true });
        if (text.length > 0) {
            this.#send({ kind: "output", stream: this.stream, text });
        }
    };

    /** Write text or bytes, settling at once. */
    readonly write: Output["write"] = (chunk) => {
        this.writeSync(chunk);

        return Promise.resolve();
    };
}
