import { join } from "node:path";
import {
    type Environment,
    type Input,
    NDJSON_TYPE,
    NdjsonDecoderStream,
    type Output,
    Pipe,
    waitAborted,
} from "@destack/environment";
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
    "ACCESSIBLE",
    "FORCE_COLOR",
    "TERM",
    "COLORTERM",
    "TZ",
    "LANG",
    "LC_ALL",
    "LC_CTYPE",
    "BROWSER",
    "PATH",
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

/** How long a command stays silent before a person sees that it waits, 300 ms. */
const WAIT_MILLISECONDS = 300;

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
            locale: environment.locale,
            timeZone: environment.timeZone,
            stdin: { isTerminal: stdin.isTerminal },
            stdout: geometryOf(stdout),
            stderr: geometryOf(stderr),
        };
        const input = new DaemonInput(stdin, command);

        // tell a person that a silent command waits, until its first answer
        const answered = new AbortController();
        const isShown = stdout.isTerminal && !words.includes("--json");
        const waiting = isShown ? showWaiting(answered.signal, environment) : undefined;
        const settle = async () => {
            answered.abort();
            await waiting;
        };

        // follow it to its exit
        try {
            // send it, falling back to this process on version skew or a machine without the route
            const url = `http://127.0.0.1:${endpoint.port}${CLI_DAEMON_PATH}`;
            const response = await environment.network.fetch(
                new Request(url, {
                    method: "POST",
                    headers: {
                        authorization: `Bearer ${endpoint.token}`,
                        "content-type": NDJSON_TYPE,
                        [CLI_VERSION_HEADER]: import.meta.destack.package.version,
                    },
                    body: input.body,
                    signal: controller.signal,
                }),
            );
            if (!response.ok || response.body === null) {
                return undefined;
            }

            return await follow(response.body, input, settle, environment);
        } catch (error) {
            // end an interrupted command
            await settle();
            if (controller.signal.aborted) {
                return INTERRUPTED;
            }

            // fall back to this process where no machine listens, never rerunning a command one took
            const code: unknown = error instanceof Error ? Reflect.get(error, "code") : undefined;
            if (code === REFUSED) {
                return undefined;
            }

            // report a machine that left before the command ended
            const [{ CommandFailure }, { CliError }, { Terminal }] = await Promise.all([
                import("../command/failure.ts"),
                import("../error/index.ts"),
                import("../terminal/index.ts"),
            ]);
            const failure = CliError.of(
                "MACHINE_UNAVAILABLE",
                "the machine is unavailable: stopped before the command ended",
                { cause: error },
            );
            const terminal = new Terminal(environment.process, environment);

            return await new CommandFailure(failure).report(words.includes("--json"), terminal);
        } finally {
            await settle();
            await input.close();
        }
    },
};

/** The caller's input on its way to the daemon, read once the command asks for it. */
class DaemonInput {
    /** The command, then the input it reads, as lines of JSON. */
    readonly body: ReadableStream<Uint8Array>;
    /** The caller's input. */
    readonly #stdin: Input;
    /** The controller of the body, absent once it ended. */
    #controller: ReadableStreamDefaultController<Uint8Array> | undefined;
    /** The reader of the input, taken once the command reads it. */
    #reader: Pick<ReadableStreamDefaultReader<Uint8Array>, "cancel"> | undefined;
    /** Whether the command reads single keys. */
    #isRaw = false;

    /** Send a command, holding back the input. */
    constructor(stdin: Input, command: unknown) {
        this.#stdin = stdin;
        this.body = new ReadableStream({
            start: (controller) => {
                this.#controller = controller;
                this.#write(command);
            },
            cancel: () => {
                this.#controller = undefined;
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
            const decoder = new TextDecoder();
            for (let read = await reader.read(); !read.done; read = await reader.read()) {
                this.#write({ stdin: decoder.decode(read.value, { stream: true }) });
            }
            this.#write({ stdin: decoder.decode() });
            this.#end();
        } catch (error) {
            // fail the request, as the command would take half an input for the whole
            this.#controller?.error(error);
            this.#controller = undefined;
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

    /** Write a value as a line of the body. */
    #write(value: unknown): void {
        this.#controller?.enqueue(new TextEncoder().encode(`${JSON.stringify(value)}\n`));
    }

    /** End the request once. */
    #end(): void {
        this.#controller?.close();
        this.#controller = undefined;
    }
}

/** Show that a command waits once it was silent for a while, until its first answer. */
async function showWaiting(answered: AbortSignal, environment: Environment<"process">) {
    // leave a command that answers at once alone
    const { clock, process } = environment;
    await clock.sleep(WAIT_MILLISECONDS, answered).catch(() => {});
    if (answered.aborted) {
        return;
    }

    // turn a sentence until the answer
    const [{ Animation }, { Terminal }] = await Promise.all([
        import("../terminal/animation.ts"),
        import("../terminal/index.ts"),
    ]);
    const terminal = new Terminal(process, environment);
    await Animation.during("Waiting for Destack", false, { terminal, environment }, () =>
        waitAborted(answered),
    );
}

/** Write a command's output and send its input as the daemon asks, to the command's exit. */
async function follow(
    body: ReadableStream<Uint8Array>,
    input: DaemonInput,
    settle: () => Promise<void>,
    environment: Environment<"process">,
): Promise<number> {
    // take each frame as it arrives
    const { stdout, stderr } = environment.process;
    for await (const frame of Pipe.through(body, new NdjsonDecoderStream())) {
        await settle();

        // write its output
        if (!(frame instanceof Object)) {
            throw new TypeError(`frame ${JSON.stringify(frame)} is invalid: not an object`);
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
            throw new TypeError(`frame ${JSON.stringify(frame)} is invalid: unknown`);
        }
    }

    // fail a command whose machine stopped
    throw new Error("the machine closed the connection");
}

/** Read how a stream stands at the caller, which its output is drawn for. */
function geometryOf({
    isTerminal,
    columns,
    rows,
}: Output): Pick<Output, "isTerminal" | "columns" | "rows"> {
    return { isTerminal, columns, rows };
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
    // pick Destack's variables and the caller's settings
    const picked: Record<string, string> = {};
    for (const [key, value] of Object.entries(variables)) {
        if (key.startsWith("DESTACK_") || FORWARDED_VARIABLES.has(key)) {
            picked[key] = value;
        }
    }

    return picked;
}
