import {
    type Environment,
    type Input,
    JsonLines,
    type Output,
    type Process,
} from "@destack/environment";
import type { Device } from "../device/device.ts";
import { schema } from "@destack/schema";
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

/** A command line a client runs on the machine, as the client typed it. */
export const CommandLineCall = schema.object({
    /** The words after the program's name. */
    words: schema.array(schema.string()),
    /** The client's working directory. */
    directory: schema.string().min(1),
    /** The client's environment variables the command reads. */
    variables: schema.record(schema.string(), schema.string()),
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

    /** Run the command line a request sends, streaming its events as JSON lines. */
    async fetch(request: Request): Promise<Response> {
        // refuse anyone but the owner on this computer
        const verified = await this.authenticator.authenticate(request, machinePackage.id);
        if (verified?.credential.kind !== "local") {
            throw MachineError.of(
                "COMMAND_UNAUTHENTICATED",
                "authentication required: only the owner on this computer runs a command line",
            );
        }

        // NOTE #Security: run as the device's current login, as the owner is the one loopback client;
        //  a computer serving several people needs the call to name its login
        const call = CommandLineCall.parse(await request.json());
        const encoder = new TextEncoder();
        const body = new ReadableStream<Uint8Array<ArrayBuffer>>({
            start: async (controller) => {
                // send each event as one JSON line
                const send = (event: CommandLineEvent) =>
                    controller.enqueue(encoder.encode(`${JSON.stringify(event)}\n`));
                const process = new CommandLineProcess(this.environment.process, call, send);

                // send the exit code, or fail the stream once the runner itself fails
                try {
                    const code = await this.run(call.words, () => Promise.resolve(this.device), {
                        ...this.environment,
                        process,
                    });
                    send({ kind: "exit", code });
                    controller.close();
                } catch (error) {
                    controller.error(error);
                }
            },
        });

        return new Response(body, { headers: { "content-type": JsonLines.type } });
    }
}

/** The process of one command a client runs on the machine: its words, directory and output. */
export class CommandLineProcess implements Process {
    /** The machine's process, which runs the command's children. */
    readonly source: Process;
    /** The command line the client sent. */
    readonly call: CommandLineCall;
    /** The standard input, closed, as the client sends none yet. */
    readonly stdin: Input;
    /** The standard output, written into its text. */
    readonly stdout: CommandLineOutput;
    /** The standard error, written into its text. */
    readonly stderr: CommandLineOutput;
    /** The exit code the command ends with, absent while it runs. */
    exitCode: number | undefined;

    /** Run a client's command line in the machine's process. */
    constructor(source: Process, call: CommandLineCall, send: (event: CommandLineEvent) => void) {
        // take the call, with no input and fresh outputs
        this.source = source;
        this.call = call;
        this.stdin = {
            readable: new ReadableStream({ start: (controller) => controller.close() }),
            isTerminal: false,
            setRawMode: () => {
                throw MachineError.of(
                    "TERMINAL_REQUIRED",
                    "terminal is required: the command runs on the machine without one",
                );
            },
        };
        this.stdout = new CommandLineOutput("stdout", send);
        this.stderr = new CommandLineOutput("stderr", send);
        this.exitCode = undefined;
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

    /** Listen to no signal, as the machine's own signals are not the command's. */
    readonly on: Process["on"] = () => ({ [Symbol.dispose]: () => undefined });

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
    /** Whether a terminal is attached: never, on the machine. */
    readonly isTerminal = false;
    /** The terminal's width: none. */
    readonly columns = undefined;
    /** The terminal's height: none. */
    readonly rows = undefined;

    /** Write a stream to a command's client. */
    constructor(stream: "stdout" | "stderr", send: (event: CommandLineEvent) => void) {
        this.stream = stream;
        this.#send = send;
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
