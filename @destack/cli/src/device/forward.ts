import { join } from "node:path";
import type { Environment, Input, Output } from "@destack/environment";
import { Profile } from "@destack/update/release";

/** The loopback path where a running machine executes forwarded CLI commands. */
export const CLI_DAEMON_PATH = "/__cli";

/** The header carrying the CLI package version to prevent skew with an older daemon. */
export const CLI_VERSION_HEADER = "destack-version";

/** The environment variable opting out of daemon forwarding for debugging or direct runs. */
const DIRECT_VARIABLE = "DESTACK_CLI_DIRECT";

/** Top-level commands that stay in the caller's process instead of forwarding to the daemon. */
const LOCAL_COMMANDS = new Set([
    "self",
    "login",
    "logout",
    "dev",
    "build",
    "check",
    "fix",
    "test",
    "publish",
    "open",
    "git",
    "new",
    "add",
    "remove",
    "upgrade",
]);

/** Environment variable names forwarded from the caller's shell to the daemon. */
const FORWARDED_VARIABLES = new Set([
    "NO_COLOR",
    "FORCE_COLOR",
    "TERM",
    "COLORTERM",
    "TZ",
    "LANG",
    "LC_ALL",
    "LC_CTYPE",
]);

/** A running machine's loopback endpoint fields needed to forward one CLI invocation. */
interface MachineEndpoint {
    /** The loopback port the running machine listens on. */
    readonly port: number;
    /** The owner's bearer token published in machine.json. */
    readonly token: string;
}

/** What the daemon sends of a command: its output, how it reads its input, and its exit. */
export type DaemonFrame =
    | { readonly stdout: string }
    | { readonly stderr: string }
    | { readonly read: true }
    | { readonly raw: boolean }
    | { readonly exit: number };

/** The exit status of an interrupted command, 128 and the number of SIGINT, as shells report. */
const INTERRUPTED = 130;

/** The code of a connection nothing listens for, as the runtime's fetch reports it. */
const REFUSED = "ConnectionRefused";

/** The caller's side of a command the running local machine executes. */
export const DaemonClient = {
    /** Run a command in the local machine, absent where this process has to run it. */
    async run(
        words: readonly string[],
        environment: Environment<"files" | "process" | "host">,
    ): Promise<number | undefined> {
        // leave commands of this process, and those without a running machine
        if (!isForwardable(words, environment)) {
            return undefined;
        }
        const endpoint = await readEndpoint(environment);
        if (endpoint === undefined) {
            return undefined;
        }

        // abort the request when the person interrupts the command
        const controller = new AbortController();
        using interrupt = environment.process.on("SIGINT", () => controller.abort());
        void interrupt;

        // describe the command and the terminal it runs at
        const { stdout, stderr, stdin, workingDirectory, variables } = environment.process;
        const command = {
            words,
            workingDirectory,
            variables: pickVariables(variables),
            stdin: { isTerminal: stdin.isTerminal },
            stdout: geometryOf(stdout),
            stderr: geometryOf(stderr),
        };
        const input = new ForwardedInput(stdin, command);

        // follow it to its exit
        try {
            // send it, falling back to this process on version skew or a machine without the route
            const url = `http://127.0.0.1:${endpoint.port}${CLI_DAEMON_PATH}`;
            const response = await environment.network.fetch(
                new Request(url, {
                    method: "POST",
                    headers: {
                        authorization: `Bearer ${endpoint.token}`,
                        "content-type": "application/x-ndjson",
                        [CLI_VERSION_HEADER]: import.meta.destack.package.version,
                    },
                    body: input.body,
                    signal: controller.signal,
                }),
            );
            if (!response.ok || response.body === null) {
                return undefined;
            }

            return await follow(response.body, input, environment);
        } catch (error) {
            // end an interrupted command
            if (controller.signal.aborted) {
                return INTERRUPTED;
            }

            // fall back to this process where no machine listens, never rerunning a command one took
            const code: unknown = error instanceof Error ? Reflect.get(error, "code") : undefined;
            if (code === REFUSED) {
                return undefined;
            }
            throw error;
        } finally {
            await input.close();
        }
    },
};

/** The caller's input on its way to the daemon, read once the command asks for it. */
class ForwardedInput {
    /** The command, then the input it reads, as lines of JSON. */
    readonly body: ReadableStream<Uint8Array>;
    /** The caller's input. */
    readonly #stdin: Input;
    /** What sends lines of the body, absent once it ended. */
    #sending: ReadableStreamDefaultController<Uint8Array> | undefined;
    /** The reader of the input, taken once the command reads it. */
    #reader: Pick<ReadableStreamDefaultReader<Uint8Array>, "cancel"> | undefined;
    /** Whether the command reads single keys. */
    #isRaw = false;

    /** Send a command, holding back the input. */
    constructor(stdin: Input, command: unknown) {
        this.#stdin = stdin;
        this.body = new ReadableStream({
            start: (controller) => {
                this.#sending = controller;
                controller.enqueue(encodeLine(command));
            },
            cancel: () => {
                this.#sending = undefined;
            },
        });
    }

    /** Send the input from here on, to its end. */
    async send(): Promise<void> {
        // read the input once
        if (this.#reader !== undefined) {
            return;
        }
        const reader = this.#stdin.readable.getReader();
        this.#reader = reader;

        // send it to its end
        try {
            // send the text of each chunk, holding back a character split between two
            const decoder = new TextDecoder();
            for (let read = await reader.read(); !read.done; read = await reader.read()) {
                this.#sendText(decoder.decode(read.value, { stream: true }));
            }
            this.#sendText(decoder.decode());
            this.#end();
        } catch (error) {
            // fail the request, as the command would take half an input for the whole
            this.#sending?.error(error);
            this.#sending = undefined;
        }
    }

    /** Read single keys, or lines again. */
    setRaw(isRaw: boolean): void {
        this.#isRaw = isRaw;
        this.#stdin.setRawMode(isRaw);
    }

    /** Give the terminal back its lines, and stop reading an input the command left open. */
    async close(): Promise<void> {
        // end the request, which leaves a waiting read nothing to send to
        this.#end();
        if (this.#isRaw) {
            this.setRaw(false);
        }

        // stop the waiting read, which would keep this process running
        await this.#reader?.cancel();
    }

    /** Send text the command reads. */
    #sendText(text: string): void {
        if (text.length > 0) {
            this.#sending?.enqueue(encodeLine({ stdin: text }));
        }
    }

    /** End the request once. */
    #end(): void {
        this.#sending?.close();
        this.#sending = undefined;
    }
}

/** Write a command's output and send its input as the daemon asks, to the command's exit. */
async function follow(
    body: ReadableStream<Uint8Array>,
    input: ForwardedInput,
    environment: Environment<"process">,
): Promise<number> {
    // take each frame as it arrives
    const { stdout, stderr } = environment.process;
    for await (const line of readLines(body)) {
        // write its output
        const frame: unknown = JSON.parse(line);
        if (!(frame instanceof Object)) {
            throw new TypeError(`frame '${line}' is invalid: not an object`);
        } else if ("stdout" in frame && typeof frame.stdout === "string") {
            await stdout.write(frame.stdout);
        } else if ("stderr" in frame && typeof frame.stderr === "string") {
            await stderr.write(frame.stderr);
        }
        // send the input it reads
        else if ("read" in frame) {
            input.send().catch(globalThis.reportError);
        } else if ("raw" in frame && typeof frame.raw === "boolean") {
            input.setRaw(frame.raw);
        }
        // end with its exit
        else if ("exit" in frame && typeof frame.exit === "number") {
            return frame.exit;
        }
        // refuse a frame of another format
        else {
            throw new TypeError(`frame '${line}' is invalid: unknown`);
        }
    }

    // fail a command whose machine stopped
    await stderr.write("error  command is unavailable: the local machine stopped while it ran\n");

    return 1;
}

/** Read how a stream stands at the caller, which its output is drawn for. */
function geometryOf({ isTerminal, columns, rows }: Output): Omit<Output, "write" | "writeSync"> {
    return { isTerminal, columns, rows };
}

/** Encode a value as a line of JSON. */
export function encodeLine(value: unknown): Uint8Array<ArrayBuffer> {
    return new TextEncoder().encode(`${JSON.stringify(value)}\n`);
}

/** Read the lines of a stream as they arrive, a last one without a line feed included. */
export async function* readLines(
    body: ReadableStream<Uint8Array>,
): AsyncGenerator<string, undefined> {
    // split the decoded text at each line feed, leaving the rest for the next read
    const reader = body.getReader();
    const decoder = new TextDecoder();
    let rest = "";
    try {
        for (let read = await reader.read(); !read.done; read = await reader.read()) {
            const lines = `${rest}${decoder.decode(read.value, { stream: true })}`.split("\n");
            rest = lines.pop() ?? "";
            yield* lines;
        }
        if (rest !== "") {
            yield rest;
        }

        return undefined;
    } finally {
        reader.releaseLock();
    }
}

/** Report whether a command line can safely forward to the running local machine. */
function isForwardable(
    words: readonly string[],
    environment: Environment<"process" | "host">,
): boolean {
    // honor explicit opt-out
    if (environment.process.variables[DIRECT_VARIABLE] === "1") {
        return false;
    }

    // find the first non-flag command word
    let command: string | undefined;
    for (let index = 0; index < words.length; index++) {
        const word = words[index];
        if (word === undefined || word === "--") {
            break;
        } else if (word === "--version" || word === "-v") {
            return false;
        } else if (word === "--space") {
            index++;
        } else if (!word.startsWith("-")) {
            command = word;
            break;
        }
    }

    // stay in-process for local lifecycle, build, or interactive commands
    return command === undefined || !LOCAL_COMMANDS.has(command);
}

/** Read port and bearer token from the profile's machine.json, returning undefined when absent. */
async function readEndpoint(
    environment: Environment<"files" | "process" | "host">,
): Promise<MachineEndpoint | undefined> {
    // locate the profile's state directory without importing MachineHome
    const explicit = environment.process.variables["DESTACK_DIRECTORY"];
    let directory: string;
    if (explicit !== undefined) {
        directory = explicit;
    } else {
        try {
            directory = join(environment.host.home, Profile.current(environment).directory);
        } catch {
            return undefined;
        }
    }
    let parsed: unknown;
    try {
        const text = await environment.files.readTextFile(join(directory, "machine.json"));
        parsed = JSON.parse(text);
    } catch {
        return undefined;
    }

    // validate the two fields needed to call loopback
    if (typeof parsed !== "object" || parsed === null) {
        return undefined;
    }
    const port: unknown = Reflect.get(parsed, "port");
    const token: unknown = Reflect.get(parsed, "token");
    if (typeof port !== "number" || typeof token !== "string") {
        return undefined;
    }

    return { port, token };
}

/** Pick caller environment variables relevant to CLI execution inside the daemon. */
function pickVariables(variables: Readonly<Record<string, string>>): Record<string, string> {
    // keep Destack variables and terminal locale/color settings
    const picked: Record<string, string> = {};
    for (const [key, value] of Object.entries(variables)) {
        if (key.startsWith("DESTACK_") || FORWARDED_VARIABLES.has(key)) {
            picked[key] = value;
        }
    }

    return picked;
}
