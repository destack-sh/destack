import { join } from "node:path";
import type { Environment } from "@destack/environment";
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
    "mcp",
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

/** A single NDJSON frame streamed back from the daemon. */
type DaemonFrame =
    | { readonly stdout: string }
    | { readonly stderr: string }
    | { readonly exit: number };

/** Forward non-interactive CLI invocations to an already-running local machine over loopback. */
export const DaemonClient = {
    /** Try forwarding a command to the local machine; return undefined to fall back in-process. */
    async run(
        words: readonly string[],
        environment: Environment<"files" | "process" | "host">,
    ): Promise<number | undefined> {
        // skip commands that must run in the caller's process
        if (!isForwardable(words, environment)) {
            return undefined;
        }

        // read machine.json directly without loading heavy machine or schema modules
        const endpoint = await readEndpoint(environment);
        if (endpoint === undefined) {
            return undefined;
        }

        // buffer piped stdin when non-interactive so file or JSON pipes work through the daemon
        const stdin = environment.process.stdin.isTerminal
            ? undefined
            : await new Response(environment.process.stdin.readable).text();

        // abort the daemon request when the caller receives SIGINT
        const controller = new AbortController();
        using interrupt = environment.process.on("SIGINT", () => controller.abort());
        void interrupt;

        // send the invocation to the local machine loopback server
        const { stdout, stderr, workingDirectory, variables } = environment.process;
        let response: Response;
        try {
            response = await environment.network.fetch(
                new Request(`http://127.0.0.1:${endpoint.port}${CLI_DAEMON_PATH}`, {
                    method: "POST",
                    headers: {
                        authorization: `Bearer ${endpoint.token}`,
                        "content-type": "application/json",
                        [CLI_VERSION_HEADER]: import.meta.destack.package.version,
                    },
                    body: JSON.stringify({
                        words,
                        workingDirectory,
                        variables: pickVariables(variables),
                        stdout: {
                            isTerminal: stdout.isTerminal,
                            columns: stdout.columns,
                            rows: stdout.rows,
                        },
                        stderr: {
                            isTerminal: stderr.isTerminal,
                            columns: stderr.columns,
                            rows: stderr.rows,
                        },
                        ...(stdin === undefined ? {} : { stdin }),
                    }),
                    signal: controller.signal,
                }),
            );
        } catch {
            // fall back in-process when the daemon is stopped or unreachable
            return undefined;
        }

        // fall back in-process on version skew or an older daemon lacking the route
        if (!response.ok || response.body === null) {
            return undefined;
        }

        // stream NDJSON frames to standard output and error until the exit frame arrives
        return await streamFrames(response.body, environment);
    },
};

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

/** Parse one NDJSON frame without type assertions. */
function parseFrame(line: string): DaemonFrame | undefined {
    // decode the JSON line and match one of the three frame shapes
    let parsed: unknown;
    try {
        parsed = JSON.parse(line);
    } catch {
        return undefined;
    }
    if (typeof parsed !== "object" || parsed === null) {
        return undefined;
    }
    const stdout: unknown = Reflect.get(parsed, "stdout");
    if (typeof stdout === "string") {
        return { stdout };
    }
    const stderr: unknown = Reflect.get(parsed, "stderr");
    if (typeof stderr === "string") {
        return { stderr };
    }
    const exit: unknown = Reflect.get(parsed, "exit");
    if (typeof exit === "number") {
        return { exit };
    }

    return undefined;
}

/** Stream NDJSON frames from the daemon response to stdout and stderr, returning the exit code. */
async function streamFrames(
    body: ReadableStream<Uint8Array>,
    environment: Environment<"process">,
): Promise<number> {
    // decode newline-delimited frames incrementally
    const reader = body.getReader();
    const decoder = new TextDecoder();
    let buffer = "";
    let exitCode = 1;
    try {
        while (true) {
            const { value, done } = await reader.read();
            if (done) {
                break;
            }
            buffer += decoder.decode(value, { stream: true });
            let newline = buffer.indexOf("\n");
            while (newline >= 0) {
                const line = buffer.slice(0, newline);
                buffer = buffer.slice(newline + 1);
                const frame = parseFrame(line);
                if (frame !== undefined) {
                    if ("stdout" in frame) {
                        await environment.process.stdout.write(frame.stdout);
                    } else if ("stderr" in frame) {
                        await environment.process.stderr.write(frame.stderr);
                    } else {
                        exitCode = frame.exit;
                    }
                }
                newline = buffer.indexOf("\n");
            }
        }
    } finally {
        reader.releaseLock();
    }

    return exitCode;
}
