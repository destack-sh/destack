import {
    NDJSON_TYPE,
    NdjsonDecoderStream,
    NdjsonEncoderStream,
    type Output,
    Pipe,
    Process,
    Telemetry,
} from "@destack/environment";
import { WorkingFileSystem } from "@destack/environment/bun";
import { Failure } from "@destack/error";
import type { ComputerDevice } from "@destack/machine/device";
import { schema } from "@destack/schema";
import { CommandCache } from "../command/cache.ts";
import type { CommandEnvironment } from "../command/context.ts";
import { CommandLine } from "../command/line.ts";
import { CLI_VERSION_HEADER, type DaemonFrame } from "./forward.ts";

/** How a standard stream stands at the caller. */
const StreamGeometry = schema.object({
    isTerminal: schema.boolean(),
    columns: schema.number().int().positive().exactOptional(),
    rows: schema.number().int().positive().exactOptional(),
});

/** A command as its caller sends it, before its input. */
const DaemonRequest = schema.object({
    words: schema.array(schema.string()),
    workingDirectory: schema.string(),
    variables: schema.record(schema.string(), schema.string()),
    locale: schema.string(),
    timeZone: schema.string(),
    stdin: schema.object({ isTerminal: schema.boolean() }),
    stdout: StreamGeometry,
    stderr: StreamGeometry,
});

/** What the caller read of its input. */
const StdinFrame = schema.object({ stdin: schema.string() });

/** A command as its caller sends it, before its input. */
type DaemonRequest = schema.Infer<typeof DaemonRequest>;

/** The local machine's side of forwarded commands, which share what they open. */
export class DaemonServer implements Disposable {
    /** Read the machine's home directory. */
    readonly #home: () => Promise<string>;
    /** The machine's environment, which each command overlays with its caller's. */
    readonly #environment: CommandEnvironment;
    /** What the commands of the login open. */
    #cache = new CommandCache();
    /** The login the cache belongs to, absent while nobody is signed in. */
    #login: string | undefined;

    /** Run commands on a machine's home and environment. */
    constructor(home: () => Promise<string>, environment: CommandEnvironment) {
        this.#home = home;
        this.#environment = environment;
    }

    /** Close the connections the commands share, as the machine stops. */
    [Symbol.dispose](): void {
        this.#cache.close("the machine stopped");
    }

    /** Run the command of a request, answering its output as it writes it. */
    async fetch(request: Request, device: ComputerDevice): Promise<Response> {
        // refuse another version, whose caller runs the command itself
        if (request.headers.get(CLI_VERSION_HEADER) !== import.meta.destack.package.version) {
            return new Response(null, { status: 409 });
        }

        // read the command, leaving its input
        const body = request.body ?? new Blob([]).stream();
        const lines = Pipe.through(body, new NdjsonDecoderStream())[Symbol.asyncIterator]();
        const command = DaemonRequest.safeParse((await lines.next()).value);
        if (!command.success) {
            return new Response(null, { status: 400 });
        }

        // start over for another login, whose commands share nothing with those still running
        const login = (await device.login())?.id;
        if (login !== this.#login) {
            this.#cache.close("the login changed");
            this.#cache = new CommandCache();
            this.#login = login;
        }

        // answer the command's frames until its exit
        const { readable, writable } = new NdjsonEncoderStream();
        const writer = writable.getWriter();
        const send = async (frame: DaemonFrame) => {
            // drop the output of a caller that left, which the request's signal interrupts
            await writer.write(frame).catch(() => undefined);
        };
        const environment = this.#caller(command.data, lines, send, request.signal);

        // run it past the deadline that the machine set for the request
        const { words } = command.data;
        const cache = this.#cache;
        const running = Telemetry.detach(device.environment.telemetry, () =>
            this.#run(words, environment, device, cache),
        );
        void running.then(async (exit) => {
            await send({ exit });
            await writer.close().catch(() => undefined);
        }, globalThis.reportError);

        return new Response(readable, { headers: { "content-type": NDJSON_TYPE } });
    }

    /** Run a command's words in its caller's environment, answering its exit status. */
    async #run(
        words: readonly string[],
        environment: CommandEnvironment,
        device: ComputerDevice,
        cache: CommandCache,
    ): Promise<number> {
        // run it, which reports its failures at the caller's terminal
        const open = async () => device;
        let exit: number;
        try {
            exit = await CommandLine.run(words, open, this.#home, environment, cache);
        } catch (error) {
            // report one that fails before it has a terminal
            await environment.process.stderr.write(`error  ${Failure.of(error).message}\n`);
            exit = 1;
        }

        // look the spaces up again after a failure, as one may have moved
        if (exit !== 0) {
            cache.forgetPlaces();
        }

        return exit;
    }

    /** Stand in for the caller's environment: its process, files, browser, locale and time zone. */
    #caller(
        command: DaemonRequest,
        lines: AsyncIterator<unknown, undefined>,
        send: (frame: DaemonFrame) => Promise<void>,
        signal: AbortSignal,
    ): CommandEnvironment {
        // stand in for its process, on the machine's files and opener
        const { workingDirectory, locale, timeZone } = command;
        const { files, opener } = this.#environment;
        const process = this.#process(command, lines, send, signal);

        return {
            ...this.#environment,
            process,
            files: new WorkingFileSystem(files, workingDirectory),
            opener: opener.from(process),
            locale,
            timeZone,
        };
    }

    /** Stand in for the caller's process: its terminal, its input and its interrupt. */
    #process(
        command: DaemonRequest,
        lines: AsyncIterator<unknown, undefined>,
        send: (frame: DaemonFrame) => Promise<void>,
        signal: AbortSignal,
    ): Process {
        // write each stream as text, holding back a character split between two chunks
        const output = (
            geometry: schema.Infer<typeof StreamGeometry>,
            frameOf: (text: string) => DaemonFrame,
        ): Output => {
            // send a chunk as text
            const decoder = new TextDecoder();
            const textOf = (chunk: string | Uint8Array) =>
                typeof chunk === "string" ? chunk : decoder.decode(chunk, { stream: true });
            const write = (chunk: string | Uint8Array) => send(frameOf(textOf(chunk)));

            // stand as the caller's stream does
            const { isTerminal, columns, rows } = geometry;

            return {
                isTerminal,
                columns,
                rows,
                write,
                writeSync: (chunk) => void write(chunk),
                onFailure: () => ({ [Symbol.dispose]: () => {} }),
            };
        };

        // run in the machine's process, as its caller
        const { process } = this.#environment;

        return Process.with(process, {
            arguments: command.words,
            workingDirectory: command.workingDirectory,
            variables: { ...process.variables, ...command.variables },
            stdin: {
                readable: DaemonServer.#input(lines, send),
                isTerminal: command.stdin.isTerminal,
                setRawMode: (raw) => void send({ raw }),
            },
            stdout: output(command.stdout, (stdout) => ({ stdout })),
            stderr: output(command.stderr, (stderr) => ({ stderr })),
            exitCode: undefined,
            on: (event, listener) => {
                // interrupt the command as its caller leaves, at once where it left already
                const subscription = new AbortController();
                if (event === "SIGINT" && signal.aborted) {
                    listener();
                } else if (event === "SIGINT") {
                    const { signal: subscribed } = subscription;
                    signal.addEventListener("abort", listener, { once: true, signal: subscribed });
                }

                return { [Symbol.dispose]: () => subscription.abort() };
            },
        });
    }

    /** Read the caller's input, asking for it once the command reads. */
    static #input(
        lines: AsyncIterator<unknown, undefined>,
        send: (frame: DaemonFrame) => Promise<void>,
    ): ReadableStream<Uint8Array> {
        const encoder = new TextEncoder();
        let isAsked = false;

        return new ReadableStream<Uint8Array>(
            {
                pull: async (controller) => {
                    // ask the caller once
                    if (!isAsked) {
                        isAsked = true;
                        await send({ read: true });
                    }

                    // take the next text, failing with a caller that left before the end
                    const { value, done } = await lines.next();
                    if (done === true) {
                        controller.close();
                    } else {
                        const { stdin } = StdinFrame.parse(value);
                        controller.enqueue(encoder.encode(stdin));
                    }
                },
            },
            { highWaterMark: 0 },
        );
    }
}
