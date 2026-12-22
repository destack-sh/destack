import type { ComputerDevice } from "@destack/machine/device";
import type { Input, Output } from "@destack/environment";
import type { ObjectConnection, ObjectStoreDescription } from "@destack/object/client";
import type { PlacementEndpoint } from "@destack/account/object";
import type { SpaceAddress } from "@destack/account/address";
import { type Identifier, schema } from "@destack/schema";
import type { CommandEnvironment, CommandSession } from "../command/context.ts";
import { CommandLine } from "../command/line.ts";
import { CLI_VERSION_HEADER } from "./forward.ts";

/** The terminal geometry of one forwarded standard stream. */
const StreamGeometry = schema.object({
    isTerminal: schema.boolean(),
    columns: schema.number().int().positive().exactOptional(),
    rows: schema.number().int().positive().exactOptional(),
});

/** The header frame posted to `/__cli` by a thin CLI process. */
const DaemonRequest = schema.object({
    words: schema.array(schema.string()),
    workingDirectory: schema.string(),
    variables: schema.record(schema.string(), schema.string()),
    stdout: StreamGeometry,
    stderr: StreamGeometry,
    stdin: schema.string().exactOptional(),
});

/** A live stdin chunk streamed after the header frame. */
const StdinFrame = schema.object({
    stdin: schema.string(),
});

/** Serve loopback CLI requests inside the warm local machine process. */
export const DaemonServer = {
    /** Create a loopback handler reusing the machine's open device and warm store state. */
    handler(
        home: () => Promise<string>,
        base: CommandEnvironment,
    ): (request: Request, device: ComputerDevice) => Promise<Response> {
        // keep open store connections, descriptions, and placements warm per active login
        let activeLogin: string | undefined;
        const connections = new Map<string, Promise<ObjectConnection>>();
        const descriptions = new Map<
            string,
            { readonly key: string; readonly opened: Promise<ObjectStoreDescription> }
        >();
        const places = new Map<
            Identifier<"space">,
            Promise<PlacementEndpoint & { readonly address: SpaceAddress }>
        >();
        const reset = () => {
            // close open store connections and drop cached descriptions and placements
            for (const pending of connections.values()) {
                void pending.then(
                    (opened) => opened.close("the login changed"),
                    () => undefined,
                );
            }
            connections.clear();
            descriptions.clear();
            places.clear();
        };
        const shared: CommandSession = {
            places,
            connection(key, open) {
                let pending = connections.get(key);
                if (pending === undefined) {
                    pending = open().catch((error: unknown) => {
                        if (connections.get(key) === pending) {
                            connections.delete(key);
                        }
                        throw error;
                    });
                    connections.set(key, pending);
                }

                return pending;
            },
            description(key, open) {
                // keep one description per store so digest updates replace old entries cleanly
                const store = key.slice(0, key.indexOf(":"));
                const cached = descriptions.get(store);
                if (cached !== undefined && cached.key === key) {
                    return cached.opened;
                }
                const opened = open().catch((error: unknown) => {
                    if (descriptions.get(store)?.opened === opened) {
                        descriptions.delete(store);
                    }
                    throw error;
                });
                descriptions.set(store, { key, opened });

                return opened;
            },
        };

        return async (request, device) => {
            // refuse version skew so the caller falls back to its own binary
            if (request.headers.get(CLI_VERSION_HEADER) !== import.meta.destack.package.version) {
                return new Response(null, { status: 409 });
            }
            if (request.body === null) {
                return new Response(null, { status: 400 });
            }

            // read the header line first, leaving the rest of the body as live stdin frames
            const read = await readRequestHeader(request.body);
            if (read === undefined) {
                return new Response(null, { status: 400 });
            }
            const { call, stdin } = read;

            // reset cached connections and placements whenever the signed-in login changes
            const loginId = (await device.login())?.id;
            if (loginId !== activeLogin) {
                reset();
                activeLogin = loginId;
            }

            // stream NDJSON frames as the command writes stdout, stderr, and finally its exit code
            const encoder = new TextEncoder();
            const stream = new ReadableStream<Uint8Array>({
                start(controller) {
                    const send = (frame: unknown) => {
                        try {
                            controller.enqueue(encoder.encode(`${JSON.stringify(frame)}\n`));
                        } catch {
                            // ignore writes after the client disconnected
                        }
                    };
                    const callEnvironment = createCallEnvironment(
                        base,
                        call,
                        stdin,
                        send,
                        request.signal,
                    );
                    void CommandLine.run(
                        call.words,
                        async () => device,
                        home,
                        callEnvironment,
                        shared,
                    )
                        .then(
                            (exit) => send({ exit }),
                            (error: unknown) => {
                                const message =
                                    error instanceof Error ? error.message : String(error);
                                send({ stderr: `${message}\n` });
                                send({ exit: 1 });
                            },
                        )
                        .finally(() => {
                            try {
                                controller.close();
                            } catch {
                                // ignore close after client abort
                            }
                        });
                },
            });

            return new Response(stream, {
                status: 200,
                headers: { "content-type": "application/x-ndjson" },
            });
        };
    },
};

/** Read the first NDJSON header line and return a live stdin stream for all subsequent frames. */
async function readRequestHeader(body: ReadableStream<Uint8Array>): Promise<
    | {
          readonly call: schema.Infer<typeof DaemonRequest>;
          readonly stdin: ReadableStream<Uint8Array>;
      }
    | undefined
> {
    // read chunks until the first newline or EOF
    const reader = body.getReader();
    const decoder = new TextDecoder();
    let buffer = "";
    let headerLine: string | undefined;
    let isDone = false;
    while (headerLine === undefined) {
        const { value, done } = await reader.read();
        if (done) {
            isDone = true;
            buffer += decoder.decode();
            headerLine = buffer;
            buffer = "";
            break;
        }
        buffer += decoder.decode(value, { stream: true });
        const newline = buffer.indexOf("\n");
        if (newline >= 0) {
            headerLine = buffer.slice(0, newline);
            buffer = buffer.slice(newline + 1);
        }
    }

    // parse the header frame
    let raw: unknown;
    try {
        raw = JSON.parse(headerLine);
    } catch {
        reader.releaseLock();

        return undefined;
    }
    const parsed = DaemonRequest.safeParse(raw);
    if (!parsed.success) {
        reader.releaseLock();

        return undefined;
    }

    // decode any buffered and subsequent `{ stdin }` NDJSON lines into a live byte stream
    const encoder = new TextEncoder();
    const initial = parsed.data.stdin;
    const stdin = new ReadableStream<Uint8Array>({
        async start(controller) {
            // enqueue any inline initial stdin and buffered trailing lines first
            if (initial !== undefined && initial.length > 0) {
                controller.enqueue(encoder.encode(initial));
            }
            const emitLine = (line: string) => {
                if (line.length === 0) {
                    return;
                }
                try {
                    const frame = StdinFrame.safeParse(JSON.parse(line));
                    if (frame.success && frame.data.stdin.length > 0) {
                        controller.enqueue(encoder.encode(frame.data.stdin));
                    }
                } catch {
                    // ignore malformed stdin frames
                }
            };
            const drain = () => {
                let newline = buffer.indexOf("\n");
                while (newline >= 0) {
                    emitLine(buffer.slice(0, newline));
                    buffer = buffer.slice(newline + 1);
                    newline = buffer.indexOf("\n");
                }
            };
            drain();
            if (isDone) {
                emitLine(buffer);
                reader.releaseLock();
                controller.close();

                return;
            }
            try {
                while (true) {
                    const { value, done } = await reader.read();
                    if (done) {
                        buffer += decoder.decode();
                        drain();
                        emitLine(buffer);
                        break;
                    }
                    buffer += decoder.decode(value, { stream: true });
                    drain();
                }
            } catch {
                // stop pumping when the request stream aborts
            } finally {
                reader.releaseLock();
                try {
                    controller.close();
                } catch {
                    // ignore close after stream cancel
                }
            }
        },
        async cancel() {
            await reader.cancel();
        },
    });

    return { call: parsed.data, stdin };
}

/** Build a per-request CommandEnvironment backed by NDJSON stream writers and caller metadata. */
function createCallEnvironment(
    base: CommandEnvironment,
    call: schema.Infer<typeof DaemonRequest>,
    stdinStream: ReadableStream<Uint8Array>,
    send: (frame: unknown) => void,
    signal: AbortSignal,
): CommandEnvironment {
    // decode text chunks written by the command into framed stdout/stderr events
    const decoder = new TextDecoder();
    const toText = (chunk: string | Uint8Array): string =>
        typeof chunk === "string" ? chunk : decoder.decode(chunk);
    const makeOutput = (
        channel: "stdout" | "stderr",
        geometry: schema.Infer<typeof StreamGeometry>,
    ): Output => ({
        write: async (chunk) => {
            send({ [channel]: toText(chunk) });
        },
        writeSync: (chunk) => {
            send({ [channel]: toText(chunk) });
        },
        isTerminal: geometry.isTerminal,
        columns: geometry.columns,
        rows: geometry.rows,
    });
    const stdin: Input = {
        readable: stdinStream,
        isTerminal: false,
        setRawMode: () => {
            throw new Error("forwarded commands do not support raw terminal mode");
        },
    };

    return {
        ...base,
        process: {
            ...base.process,
            arguments: call.words,
            workingDirectory: call.workingDirectory,
            variables: { ...base.process.variables, ...call.variables },
            stdin,
            stdout: makeOutput("stdout", call.stdout),
            stderr: makeOutput("stderr", call.stderr),
            exitCode: undefined,
            on: (event, listener) => {
                // map HTTP client disconnect to SIGINT for clean cancellation
                if (event !== "SIGINT") {
                    return { [Symbol.dispose]: () => undefined };
                }
                const onAbort = () => listener();
                signal.addEventListener("abort", onAbort, { once: true });

                return {
                    [Symbol.dispose]: () => signal.removeEventListener("abort", onAbort),
                };
            },
        },
    };
}
