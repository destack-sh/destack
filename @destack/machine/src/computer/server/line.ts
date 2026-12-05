import type { Environment, Input, Output, Process } from "@destack/environment";
import type { Device } from "../device/device.ts";
import type { CommandResult } from "../process/command.ts";
import { MachineError } from "../../error/error.ts";

/** The environment a command runs in: the computer's, with the command's process. */
export type CommandLineHost = Environment<"files" | "process" | "host" | "opener" | "server">;

/** Run a command line on a device in an environment, answering its exit code, as the cli does. */
export type CommandLineRunner = (
    words: readonly string[],
    open: () => Promise<Device>,
    environment: CommandLineHost,
) => Promise<number>;

/** A command line a client runs on the machine, as the client typed it. */
export interface CommandLineCall {
    /** The words after the program's name. */
    readonly words: readonly string[];
    /** The client's working directory. */
    readonly directory: string;
    /** The client's environment variables the command reads. */
    readonly variables: Readonly<Record<string, string>>;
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
    constructor(source: Process, call: CommandLineCall) {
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
        this.stdout = new CommandLineOutput();
        this.stderr = new CommandLineOutput();
        this.exitCode = undefined;
    }

    /** Run the command on a device in the computer's environment, answering its code and output. */
    async execute(
        run: CommandLineRunner,
        device: Device,
        host: CommandLineHost,
    ): Promise<CommandResult> {
        // run the words with this process in place of the computer's
        const code = await run(this.call.words, () => Promise.resolve(device), {
            ...host,
            process: this,
        });

        return { code, output: this.stdout.text, errors: this.stderr.text };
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

/** A command's standard output or error, written into text. */
export class CommandLineOutput implements Output {
    /** The text written so far. */
    #text = "";
    /** The decoder of written bytes, which keeps a character split across writes. */
    readonly #decoder = new TextDecoder();
    /** Whether a terminal is attached: never, on the machine. */
    readonly isTerminal = false;
    /** The terminal's width: none. */
    readonly columns = undefined;
    /** The terminal's height: none. */
    readonly rows = undefined;

    /** The text written so far. */
    get text(): string {
        return this.#text;
    }

    /** Write text or bytes at once. */
    readonly writeSync: Output["writeSync"] = (chunk) => {
        this.#text +=
            typeof chunk === "string" ? chunk : this.#decoder.decode(chunk, { stream: true });
    };

    /** Write text or bytes, settling at once. */
    readonly write: Output["write"] = (chunk) => {
        this.writeSync(chunk);

        return Promise.resolve();
    };
}
