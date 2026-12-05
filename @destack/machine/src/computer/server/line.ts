import {
    type Environment,
    type Input,
    NDJSON_TYPE,
    type Output,
    type Process,
    type Signal,
} from "@destack/environment";
import type { Device } from "../device/device.ts";
import { CallError } from "@destack/object/error";
import { present, schema } from "@destack/schema";
import type { Authenticator } from "../device/authentication/authenticator.ts";
import { MachineError } from "../../error/error.ts";
import type {} from "@destack/package/import-meta";

/** The environment of the computer that command lines run on. */
export type CommandLineComputer = Environment<"files" | "process" | "host" | "opener" | "server">;

/** The environment a command runs in: the computer's, with its client's process and files. */
export type CommandLineHost = CommandLineComputer & {
    /** The files of the client the command runs for. */
    readonly clientFiles: ClientFiles;
};

/** A path's status on the client: whether it is a regular file, and its size in bytes. */
export const ClientFileStatus = schema.object({
    /** Whether it is a regular file. */
    isFile: schema.boolean(),
    /** Its size in bytes. */
    size: schema.number().int().nonnegative(),
});

/** A path's status on the client. */
export type ClientFileStatus = schema.Infer<typeof ClientFileStatus>;

/** The files of the client a command line runs for, which only the client reaches. */
export interface ClientFiles {
    /** Read a path's status, absent where nothing is. */
    readonly stat: (path: string) => Promise<ClientFileStatus | undefined>;
    /** Read a file's bytes from a start to an end, refusing a file that became shorter. */
    readonly read: (path: string, start: number, end: number) => Promise<Uint8Array<ArrayBuffer>>;
    /** Save bytes at a path once whole, refusing an existing file where the path must be new. */
    readonly save: (
        path: string,
        body: ReadableStream<Uint8Array>,
        isNew: boolean,
    ) => Promise<void>;
}

/** Run a command line on a device in an environment, answering its exit code, as the cli does. */
export type CommandLineRunner = (
    words: readonly string[],
    open: () => Promise<Device>,
    environment: CommandLineHost,
) => Promise<number>;

/** The bytes of events a command line queues for a client that reads slowly: 16 reads of 64 KiB. */
const QUEUED_BYTES = 1 << 20;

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
    /** A question for a path's status on the client, which the client answers by its number. */
    schema.object({
        kind: schema.literal("stat"),
        request: schema.number().int().nonnegative(),
        path: schema.string(),
    }),
    /** A question for a file's bytes on the client from a start to an end. */
    schema.object({
        kind: schema.literal("read"),
        request: schema.number().int().nonnegative(),
        path: schema.string(),
        start: schema.number().int().nonnegative(),
        end: schema.number().int().nonnegative(),
    }),
    /** A file to save on the client, whose bytes the chunks of the same number carry. */
    schema.object({
        kind: schema.literal("save"),
        request: schema.number().int().nonnegative(),
        path: schema.string(),
        isNew: schema.boolean(),
    }),
    /** Some bytes of a file to save, in base64, an empty chunk ending them. */
    schema.object({
        kind: schema.literal("chunk"),
        request: schema.number().int().nonnegative(),
        bytes: schema.string(),
    }),
    /** The command's end, with its exit code. */
    schema.object({ kind: schema.literal("exit"), code: schema.number().int() }),
]);

/** One event of a command line running on the machine. */
export type CommandLineEvent = schema.Infer<typeof CommandLineEvent>;

/** A client's answer to a question about its files, by the question's number. */
export const CommandLineAnswer = schema.discriminatedUnion("kind", [
    /** A path's status, absent where nothing is. */
    schema.object({ kind: schema.literal("stat"), status: ClientFileStatus.nullable() }),
    /** A file's bytes, in base64. */
    schema.object({ kind: schema.literal("read"), bytes: schema.string() }),
    /** The save of a file, done. */
    schema.object({ kind: schema.literal("saved") }),
    /** The failure of any question, as the client's call error and the messages of its causes. */
    schema.object({
        kind: schema.literal("failed"),
        error: schema.unknown(),
        causes: schema.array(schema.string()),
    }),
]);

/** A client's answer to a question about its files. */
export type CommandLineAnswer = schema.Infer<typeof CommandLineAnswer>;

/** The owner's command lines on the machine, each streaming its events back to its client. */
export class CommandLineServer {
    /** Run a command line, as the program's command line does. */
    readonly run: CommandLineRunner;
    /** The machine's device, which the command lines open. */
    readonly device: Device;
    /** The computer's environment, which the command lines run in. */
    readonly environment: CommandLineComputer;
    /** The authenticator telling the owner on this computer from other callers. */
    readonly authenticator: Pick<Authenticator, "authenticate">;
    /** The running command lines' processes and files, by their client's identifier. */
    readonly #running = new Map<
        string,
        { readonly process: CommandLineProcess; readonly files: CommandLineFiles }
    >();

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
        const verified = await this.authenticator.authenticate(
            request,
            import.meta.destack.package.id,
        );
        if (verified?.credential.kind !== "local") {
            throw MachineError.of(
                "COMMAND_UNAUTHENTICATED",
                "authentication required: only the owner on this computer runs a command line",
            );
        }

        // run a new command line
        const { pathname } = new URL(request.url);
        if (pathname === COMMAND_PATH) {
            return this.#start(CommandLineCall.parse(await request.json()));
        }

        // find the running one a path below names
        const [id = "", question] = pathname.slice(COMMAND_PATH.length + 1).split("/");
        const running = this.#running.get(id);
        if (running === undefined) {
            throw MachineError.of("COMMAND_NOT_FOUND", `command '${id}' not found`);
        }

        // give it its input
        if (question === undefined) {
            running.process.input(await request.bytes());
        }
        // give it an answer about its client's files
        else {
            const answer = CommandLineAnswer.parse(await request.json());
            running.files.answer(
                schema.number().int().nonnegative().parse(Number(question)),
                answer,
            );
        }

        return new Response(null, { status: 204 });
    }

    /** Run a command line, streaming its events as JSON lines until it exits. */
    #start(call: CommandLineCall): Response {
        // interrupt the command once its client left, as Ctrl-C does, and fail its questions
        const events = new CommandLineEvents(() => {
            process.signal("SIGINT");
            clientFiles.cancel();
        });
        const process = new CommandLineProcess(this.environment.process, call, events);
        const clientFiles = new CommandLineFiles(events);
        this.#running.set(call.id, { process, files: clientFiles });

        // NOTE #Security: run it with the client's process, opener and files as the device's current login,
        //  as the owner is the one loopback client; a computer serving several people needs the call to name its login
        const opener = { openUrl: async (url: string) => events.send({ kind: "open", url }) };
        const environment = { ...this.environment, process, opener, clientFiles };
        void this.run(call.words, () => Promise.resolve(this.device), environment)
            .then((code) => {
                events.send({ kind: "exit", code });
                events.close();
            })
            // fail the stream once the runner itself fails
            .catch((error: unknown) => events.error(error))
            // forget it once it ended
            .finally(() => this.#running.delete(call.id));

        return new Response(events.readable, { headers: { "content-type": NDJSON_TYPE } });
    }
}

/** A command line's events to its client as JSON lines, pausing writers while it lags. */
export class CommandLineEvents {
    /** The JSON lines the client reads. */
    readonly readable: ReadableStream<Uint8Array<ArrayBuffer>>;
    /** The controller of the lines. */
    readonly #controller: ReadableStreamDefaultController<Uint8Array<ArrayBuffer>>;
    /** The encoder of each line. */
    readonly #encoder = new TextEncoder();
    /** The wait for the client to read, absent while none waits. */
    #reading: PromiseWithResolvers<void> | undefined;
    /** Whether the client left. */
    #isCancelled = false;

    /** Stream events to a client, calling back once it leaves. */
    constructor(cancel: () => void) {
        // queue up to a bounded number of bytes, resuming a waiting writer once the client reads
        let opened: ReadableStreamDefaultController<Uint8Array<ArrayBuffer>> | undefined;
        this.readable = new ReadableStream<Uint8Array<ArrayBuffer>>(
            {
                start: (controller) => void (opened = controller),
                pull: () => this.#reading?.resolve(),
                cancel: () => {
                    this.#isCancelled = true;
                    this.#reading?.resolve();
                    cancel();
                },
            },
            new ByteLengthQueuingStrategy({ highWaterMark: QUEUED_BYTES }),
        );
        this.#controller = present(opened, "the events' controller");
    }

    /** Send an event as one JSON line, unless the client left, which reads no more. */
    send(event: CommandLineEvent): void {
        if (!this.#isCancelled) {
            this.#controller.enqueue(this.#encoder.encode(`${JSON.stringify(event)}\n`));
        }
    }

    /** Wait until the client read the queue below its bytes, failing once it left. */
    async ready(): Promise<void> {
        // wait for each read while the queue stays full
        while (!this.#isCancelled && (this.#controller.desiredSize ?? 0) <= 0) {
            this.#reading = Promise.withResolvers();
            await this.#reading.promise;
        }

        // refuse writing for a client that left
        if (this.#isCancelled) {
            throw MachineError.of("COMMAND_BROKEN", "command line is broken: its client left");
        }
    }

    /** End the events, unless the client left, which ended them. */
    close(): void {
        if (!this.#isCancelled) {
            this.#controller.close();
        }
    }

    /** Fail the events. */
    error(error: unknown): void {
        this.#controller.error(error);
    }
}

/** The files of a command line's client, asked about through its event stream. */
export class CommandLineFiles implements ClientFiles {
    /** The events to the client. */
    readonly #events: CommandLineEvents;
    /** The questions waiting for the client's answer, by their number. */
    readonly #waiting = new Map<number, PromiseWithResolvers<CommandLineAnswer>>();
    /** The number of the next question. */
    #next = 0;

    /** Ask a client about its files through its event stream. */
    constructor(events: CommandLineEvents) {
        this.#events = events;
    }

    /** Read a path's status on the client. */
    readonly stat: ClientFiles["stat"] = async (path) => {
        // ask for the status, refusing an answer of another kind
        const { request, answered } = this.#ask();
        this.#events.send({ kind: "stat", request, path });
        const answer = await answered;
        if (answer.kind !== "stat") {
            throw CommandLineFiles.#refusal(answer, "stat");
        }

        return answer.status ?? undefined;
    };

    /** Read a file's bytes on the client from a start to an end. */
    readonly read: ClientFiles["read"] = async (path, start, end) => {
        // ask for the bytes, refusing an answer of another kind
        const { request, answered } = this.#ask();
        this.#events.send({ kind: "read", request, path, start, end });
        const answer = await answered;
        if (answer.kind !== "read") {
            throw CommandLineFiles.#refusal(answer, "read");
        }

        return Uint8Array.fromBase64(answer.bytes);
    };

    /** Save bytes at a path on the client, sending them as they arrive, then their end. */
    readonly save: ClientFiles["save"] = async (path, body, isNew) => {
        // announce the file, then send its bytes as the client reads them, and an empty chunk
        const { request, answered } = this.#ask();
        this.#events.send({ kind: "save", request, path, isNew });
        for await (const chunk of body) {
            await this.#events.ready();
            this.#events.send({ kind: "chunk", request, bytes: chunk.toBase64() });
        }
        this.#events.send({ kind: "chunk", request, bytes: "" });

        // wait until the client saved it whole
        const answer = await answered;
        if (answer.kind !== "saved") {
            throw CommandLineFiles.#refusal(answer, "saved");
        }
    };

    /** Take the client's answer to a question by its number. */
    answer(request: number, answer: CommandLineAnswer): void {
        // refuse an answer to no open question
        const waiting = this.#waiting.get(request);
        if (waiting === undefined) {
            throw MachineError.of(
                "COMMAND_ANSWER_INVALID",
                `answer '${request}' is invalid: unasked`,
            );
        }

        // settle the question
        this.#waiting.delete(request);
        waiting.resolve(answer);
    }

    /** Fail the questions still waiting, as their client left. */
    cancel(): void {
        for (const waiting of this.#waiting.values()) {
            waiting.reject(
                MachineError.of("COMMAND_BROKEN", "command line is broken: its client left"),
            );
        }
        this.#waiting.clear();
    }

    /** Open the next question, answering its number and its answer once it arrives. */
    #ask(): { readonly request: number; readonly answered: Promise<CommandLineAnswer> } {
        // number it and wait for its answer
        const request = this.#next++;
        const waiting = Promise.withResolvers<CommandLineAnswer>();
        this.#waiting.set(request, waiting);

        return { request, answered: waiting.promise };
    }

    /** Rebuild a cause chain from its messages, outermost first, absent without any. */
    static #causes(messages: readonly string[]): Error | undefined {
        return messages.reduceRight<Error | undefined>(
            (cause, message) => new Error(message, { cause }),
            undefined,
        );
    }

    /** Read an answer of another kind than the question's as its error: the client's failure. */
    static #refusal(answer: CommandLineAnswer, kind: CommandLineAnswer["kind"]): Error {
        // rebuild the client's failure with its cause chain
        if (answer.kind === "failed") {
            const cause = CommandLineFiles.#causes(answer.causes);

            return (
                CallError.fromJson(answer.error, { cause }) ??
                MachineError.of("COMMAND_BROKEN", "command line is broken: its client failed")
            );
        }
        // refuse an answer to another question
        else {
            return MachineError.of(
                "COMMAND_ANSWER_INVALID",
                `answer ${answer.kind} is invalid: the question asked for ${kind}`,
            );
        }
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
    constructor(source: Process, call: CommandLineCall, events: CommandLineEvents) {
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
                events.send({ kind: "raw", isRaw });
            },
        };

        // write to the client's outputs as its terminal is
        this.stdout = new CommandLineOutput("stdout", terminal.isOutput, terminal, events);
        this.stderr = new CommandLineOutput("stderr", terminal.isError, terminal, events);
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
    /** The events to the command's client. */
    readonly #events: CommandLineEvents;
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
        events: CommandLineEvents,
    ) {
        // take the stream and its terminal's size
        this.stream = stream;
        this.#events = events;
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
            this.#events.send({ kind: "output", stream: this.stream, text });
        }
    };

    /** Write text or bytes, settling once the client read the queue below its bytes. */
    readonly write: Output["write"] = (chunk) => {
        this.writeSync(chunk);

        return this.#events.ready();
    };
}
