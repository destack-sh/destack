import { ProcessError } from "./error.ts";
import { closeSync, openSync, writeSync } from "node:fs";
import { availableParallelism } from "node:os";
import { isatty } from "node:tty";
import { createRequire } from "node:module";
import type * as ffi from "bun:ffi";
import { nth } from "@destack/schema";
import type { BunPlugin, FileSink } from "bun";
import {
    type Input,
    type ModuleLoader,
    type Output,
    type Process,
    type ProcessChannel,
    type ProcessUsage,
    type Runtime,
    type Signal,
    type CommandOptions,
    type SpawnOptions,
    type SubprocessOutput,
    type StandardStream,
    Subprocess,
    type FailureListener,
} from "./process.ts";

/** The file descriptor of standard input, as POSIX fixes it. */
const STDIN = 0;

/** The file descriptor of standard output, as POSIX fixes it. */
const STDOUT = 1;

/** The file descriptor of standard error, as POSIX fixes it. */
const STDERR = 2;

/** The pause before writing again to a full pipe: a reader drains 64 KiB in well under it. */
const FULL_PIPE_PAUSE_MILLISECONDS = 1;

/** The mode of a file a child's stream creates: its owner reads and writes it. */
const PRIVATE_FILE_MODE = 0o600;

/** The page counts macOS reclaims for new work: free, speculative, purgeable and file pages. */
const RECLAIMABLE_PAGES = [
    "vm.page_free_count",
    "vm.page_speculative_count",
    "vm.page_purgeable_count",
    "vm.page_pageable_external_count",
] as const;

/** The sysctl of the size of a page in bytes. */
const PAGE_SIZE = "vm.pagesize";

/** The bytes of a 64-bit sysctl value, the widest one read here. */
const WIDE_BYTES = 8;

/** The mask of a 32-bit sysctl value's bytes, read from the low half on a little-endian host. */
const NARROW_MASK = 0xffff_ffffn;

/** Load Bun's FFI synchronously on first use, so Node loads this module without it. */
const load: (specifier: "bun:ffi") => typeof ffi = createRequire(import.meta.url);

/** The microseconds of a second, the unit `process.cpuUsage` reports in. */
const MICROSECONDS_PER_SECOND = 1_000_000;

/** The process events reporting a failure nothing caught. */
type FailureEvent = "uncaughtException" | "unhandledRejection";

// NOTE #Architecture: process-wide state, mirroring reportError, which is process-wide
/** The errors reportError reports in this process, as ErrorEvents a browser dispatches. */
const REPORTS = new EventTarget();

// NOTE #Architecture: process-wide state, mirroring Bun's plugin registry, which is process-wide
/** The exports each specifier is defined with in this process, as Bun's plugins answer it. */
const DEFINED_MODULES = new Map<string, Readonly<Record<string, unknown>>>();

/** The process Bun runs, through Node's `process` and `Bun.spawn`. */
export class BunProcess implements Process {
    /** The standard output. */
    readonly stdout: Output = BunProcess.#output(process.stdout, STDOUT);
    /** The standard error. */
    readonly stderr: Output = BunProcess.#output(process.stderr, STDERR);
    /** The standard input, once read. */
    #stdin: Input | undefined;
    /** The channel to the parent, once read. */
    #parent: ProcessChannel | undefined;
    /** The runtime, read on first use. */
    #runtime: (Runtime & { readonly plugin: (plugin: BunPlugin) => Promise<void> }) | undefined;
    /** Read an integer sysctl by name on macOS, bound on first use. */
    #sysctl: ((name: string) => number) | undefined;

    /** The standard input, read from its first access on. */
    get stdin(): Input {
        this.#stdin ??= {
            readable: Bun.stdin.stream(),
            // ask the descriptor, as Node's isTTY is absent off a terminal
            isTerminal: isatty(STDIN),
            setRawMode: (isRaw) => {
                // switch a terminal's mode, refusing a pipe, which has none
                if (!process.stdin.isTTY) {
                    throw new TypeError("standard input is invalid: not a terminal");
                }
                process.stdin.setRawMode(isRaw);
            },
        };

        return this.#stdin;
    }

    /** The arguments after the executable and the script. */
    get arguments(): readonly string[] {
        return process.argv.slice(2);
    }

    /** The environment variables. */
    get variables(): Readonly<Record<string, string>> {
        return Object.fromEntries(
            Object.entries(process.env).flatMap(([name, value]) =>
                value === undefined ? [] : [[name, value]],
            ),
        );
    }

    /** The working directory. */
    get workingDirectory(): string {
        return process.cwd();
    }

    /** The process identifier. */
    get id(): number {
        return process.pid;
    }

    /** When the process started: its time origin, in UTC epoch milliseconds. */
    get startedAt(): number {
        return performance.timeOrigin;
    }

    /** The user the process runs as, absent on Windows. */
    get userId(): number | undefined {
        return process.getuid?.();
    }

    /** The path of the running executable. */
    get executable(): string {
        return process.execPath;
    }

    /** The path of the script the runtime runs, a release program's bundle. */
    get script(): string {
        // read the script's path from the arguments, which Bun.main and Node's entry both equal
        const [, script] = process.argv;
        if (script === undefined) {
            throw ProcessError.of("FILE_NOT_FOUND", "process script not found");
        }

        return script;
    }

    /** The module loader, resolving as Bun does and defining modules through its plugins. */
    readonly loader: ModuleLoader = {
        resolve: (specifier, directory) => Bun.resolveSync(specifier, directory),
        define: (specifier, exports) => {
            // define a specifier once per module instance, as Bun's plugins live for the whole process
            if (DEFINED_MODULES.get(specifier) === exports) {
                return;
            }
            DEFINED_MODULES.set(specifier, exports);
            Bun.plugin({
                name: `destack-module ${specifier}`,
                setup(build) {
                    build.module(specifier, () => ({ exports: { ...exports }, loader: "object" }));
                },
            });
        },
    };

    /** The runtime running the process, which also takes module loader plugins. */
    get runtime(): Runtime & { readonly plugin: (plugin: BunPlugin) => Promise<void> } {
        // read Bun's build once, on first use, so a Node process can load this module
        this.#runtime ??= {
            revision: Bun.revision,
            isStandalone: Bun.isStandaloneExecutable,
            plugin: async (plugin) => {
                await Bun.plugin(plugin);
            },
        };

        return this.#runtime;
    }

    /** Find a command on the process's search path, absent when none. */
    which(command: string): string | undefined {
        return BunProcess.which(command, this.variables["PATH"]);
    }

    /** Report whether the process's loader finds a shared library, loading the FFI on use. */
    async hasLibrary(name: string): Promise<boolean> {
        // open and close the library, a library the loader cannot load counting as absent
        const { dlopen } = await import("bun:ffi");
        try {
            dlopen(name, {}).close();

            return true;
        } catch {
            return false;
        }
    }

    /** Find a command on a search path, absent when none, for every process that searches one. */
    static which(command: string, path: string | undefined): string | undefined {
        return Bun.which(command, path === undefined ? {} : { PATH: path }) ?? undefined;
    }

    /** The channel to the parent process, absent when no parent connected it. */
    get parent(): ProcessChannel | undefined {
        // read the channel Node's process opens for a connected child
        if (process.send === undefined) {
            return undefined;
        }

        // listen once for the close of the channel
        this.#parent ??= {
            send: (message) => {
                process.send?.(message);
            },
            on: (listener) => {
                process.on("message", listener);

                return { [Symbol.dispose]: () => process.off("message", listener) };
            },
            disconnect: () => {
                process.disconnect?.();
            },
            disconnected: new Promise((resolve) => {
                process.once("disconnect", () => resolve());
            }),
        };

        return this.#parent;
    }

    /** Send a signal to a process by its id, or to a process group by its negated id. */
    kill(id: number, signal: Signal = "SIGTERM"): void {
        try {
            process.kill(id, signal);
        } catch (error) {
            throw BunProcess.refusal(error, `signal ${id}`);
        }
    }

    /** Tell a listener of each uncaught or reported failure; uncaught ones end the process. */
    onFailure(listener: FailureListener): Disposable {
        // run the listener, then raise the failure again when no other listener handles it
        const fail = (event: FailureEvent, error: unknown, raise: () => void) => {
            const isFatal = process.listenerCount(event) === 1;
            const finish = () => {
                if (isFatal) {
                    remove();
                    raise();
                }
            };
            Promise.resolve(listener(error, "uncaught")).then(finish, (failure: unknown) => {
                finish();
                BunProcess.#raise(failure);
            });
        };

        // raise each failure as the process raises it by default
        const onException = (error: Error) =>
            fail("uncaughtException", error, () => BunProcess.#raise(error));
        const onRejection = (reason: unknown) =>
            fail("unhandledRejection", reason, () => void Promise.reject(reason));

        // hear reported errors as browsers dispatch them, handling each so the process lives on
        BunProcess.#reportAsBrowsers();
        const onReport = (event: Event) => {
            if (event instanceof ErrorEvent) {
                event.preventDefault();
                Promise.resolve(listener(event.error, "reported")).catch((failure: unknown) =>
                    BunProcess.#raise(failure),
                );
            }
        };
        const remove = () => {
            process.off("uncaughtException", onException);
            process.off("unhandledRejection", onRejection);
            REPORTS.removeEventListener("error", onReport);
        };
        process.on("uncaughtException", onException);
        process.on("unhandledRejection", onRejection);
        REPORTS.addEventListener("error", onReport);

        return { [Symbol.dispose]: remove };
    }

    /** Raise an error as an uncaught exception, outside the current task. */
    static #raise(error: unknown): void {
        setTimeout(() => {
            throw error;
        });
    }

    /** Make reportError dispatch an ErrorEvent to the reports, as browsers do on the global. */
    static #reportAsBrowsers(): void {
        Reflect.set(globalThis, "reportError", (error: unknown) => {
            // dispatch the error, writing one no listener handled to standard error, as a console does
            const message = error instanceof Error ? error.message : String(error);
            const event = new ErrorEvent("error", { error, message, cancelable: true });
            if (REPORTS.dispatchEvent(event)) {
                process.stderr.write(
                    `${error instanceof Error ? (error.stack ?? message) : message}\n`,
                );
            }
        });
    }

    /** Read the CPU time the process used so far, in seconds, by mode, and its resident memory. */
    usage(): ProcessUsage {
        const { user, system } = process.cpuUsage();

        return {
            user: user / MICROSECONDS_PER_SECOND,
            system: system / MICROSECONDS_PER_SECOND,
            memory: process.memoryUsage.rss(),
        };
    }

    /** Read the memory the machine has for more work, in bytes, within its container's limit. */
    availableMemory(): number {
        // count macOS's reclaimable pages, which Bun's free pages leave out
        if (process.platform === "darwin") {
            this.#sysctl ??= BunProcess.#bindSysctl();
            const sysctl = this.#sysctl;
            const pages = RECLAIMABLE_PAGES.reduce((total, name) => total + sysctl(name), 0);

            return pages * sysctl(PAGE_SIZE);
        }
        // read the free memory elsewhere
        else {
            return process.availableMemory();
        }
    }

    /** Bind macOS's `sysctlbyname` through Bun's FFI to read integer sysctls. */
    static #bindSysctl(): (name: string) => number {
        // open libSystem's call
        const bun = load("bun:ffi");
        const library = bun.dlopen("/usr/lib/libSystem.B.dylib", {
            sysctlbyname: { args: ["ptr", "ptr", "ptr", "ptr", "u64"], returns: "i32" },
        });

        return (name) => {
            // ask for the value into a buffer as wide as a 64-bit integer
            const key = Buffer.from(`${name}\0`);
            const value = new BigUint64Array(1);
            const size = new BigUint64Array([BigInt(WIDE_BYTES)]);
            const status = library.symbols.sysctlbyname(
                bun.ptr(key),
                bun.ptr(value),
                bun.ptr(size),
                null,
                0,
            );
            if (status !== 0) {
                throw ProcessError.of(
                    "PROCESS_BROKEN",
                    `sysctl '${name}' failed with status ${status}`,
                );
            }

            // take a 32-bit value's low half
            const read = nth([...value], 0);
            const isWide = nth([...size], 0) === BigInt(WIDE_BYTES);

            return Number(isWide ? read : read & NARROW_MASK);
        };
    }

    /** Read how many threads the process may run at once, within its CPU affinity. */
    availableParallelism(): number {
        return availableParallelism();
    }

    /** Call a listener on each signal until the subscription disposes. */
    on(signal: Signal, listener: () => void): Disposable {
        process.on(signal, listener);

        return { [Symbol.dispose]: () => process.off(signal, listener) };
    }

    /** The exit code the process ends with once its work settles, absent for zero. */
    get exitCode(): number | undefined {
        const { exitCode } = process;

        return typeof exitCode === "number" ? exitCode : undefined;
    }

    /** End the process with an exit code once its work settles. */
    set exitCode(code: number | undefined) {
        process.exitCode = code;
    }

    /** End the process with an exit code, zero by default. */
    exit(code = 0): never {
        process.exit(code);
    }

    /** Start a child process from a command and its arguments. */
    spawn(command: readonly string[], options: SpawnOptions = {}): Subprocess {
        return BunProcess.#subprocess(BunProcess.#start(command, options, {}));
    }

    /** Run a command to completion and read its whole output, as Deno's `Command.output` does. */
    async run(command: readonly string[], options: CommandOptions = {}): Promise<SubprocessOutput> {
        // start it with its input piped in when given, writing and closing it
        const { input, ...started } = options;
        const child = this.spawn(command, {
            ...started,
            stdin: input === undefined ? "ignore" : "pipe",
            stdout: "pipe",
            stderr: "pipe",
        });
        if (input !== undefined) {
            const writer = child.stdin.getWriter();
            await writer.write(typeof input === "string" ? new TextEncoder().encode(input) : input);
            await writer.close();
        }

        return child.output();
    }

    /** Start a command connected to this process by a channel. */
    fork(
        command: readonly string[],
        options: SpawnOptions = {},
    ): Subprocess & { readonly channel: ProcessChannel } {
        // start the child, passing its messages to the channel's listeners
        const listeners = new Set<(message: unknown) => void>();
        const { promise: disconnected, resolve: disconnect } = Promise.withResolvers<void>();
        const child = BunProcess.#start(command, options, {
            ipc: (message) => {
                for (const listener of listeners) {
                    listener(message);
                }
            },
            onDisconnect: () => disconnect(),
        });

        // settle the channel once the child exits
        child.exited.then(
            () => disconnect(),
            () => disconnect(),
        );
        const channel: ProcessChannel = {
            send: (message) => child.send(message),
            on: (listener) => {
                listeners.add(listener);

                return { [Symbol.dispose]: () => listeners.delete(listener) };
            },
            disconnect: () => child.disconnect(),
            disconnected,
        };

        return { ...BunProcess.#subprocess(child), channel };
    }

    /** Start a child with its streams, killing it once the signal aborts. */
    static #start(
        command: readonly string[],
        options: SpawnOptions,
        connection: {
            readonly ipc?: (message: unknown) => void;
            readonly onDisconnect?: () => void;
        },
    ): Bun.Subprocess {
        // open the files the child's streams read and write
        const isDetached = options.isDetached === true;
        const opened = new Map<string, number>();
        const stdio = (stream: StandardStream, flags: "r" | "a") =>
            typeof stream === "string" ? stream : BunProcess.#open(stream.file, flags, opened);
        const child = Bun.spawn([...command], {
            ...(options.workingDirectory === undefined ? {} : { cwd: options.workingDirectory }),
            ...(options.variables === undefined ? {} : { env: { ...options.variables } }),
            ...(options.signal === undefined ? {} : { signal: options.signal }),
            ...(isDetached ? { detached: true } : {}),
            ...connection,
            stdin: stdio(options.stdin ?? "ignore", "r"),
            stdout: stdio(options.stdout ?? (isDetached ? "ignore" : "pipe"), "a"),
            stderr: stdio(options.stderr ?? (isDetached ? "ignore" : "inherit"), "a"),
        });

        // close the parent's copies of the files the child writes, and stop waiting for a detached child
        for (const descriptor of opened.values()) {
            closeSync(descriptor);
        }
        if (isDetached) {
            child.unref();
        }

        return child;
    }

    /** Read a Bun subprocess as a subprocess. */
    static #subprocess(child: Bun.Subprocess): Subprocess {
        // read its streams, and its output through them
        const stdout = BunProcess.#readable(child.stdout);
        const stderr = BunProcess.#readable(child.stderr);

        // answer it as a subprocess
        const subprocess: Subprocess = {
            id: child.pid,
            stdin: BunProcess.#sink(child.stdin),
            stdout,
            stderr,
            exited: child.exited,
            get signal() {
                return child.signalCode ?? undefined;
            },
            kill: (signal) => child.kill(signal),
            output: () => Subprocess.output(subprocess),
        };

        return subprocess;
    }

    /** Open a file a child's stream reads or appends to, once per spawn and mode. */
    static #open(path: string, flags: "r" | "a", opened: Map<string, number>): number {
        // reuse the descriptor both outputs of one file share
        const key = `${flags} ${path}`;
        const known = opened.get(key);
        if (known !== undefined) {
            return known;
        }

        // open it, created private when missing
        const descriptor = openSync(path, flags, PRIVATE_FILE_MODE);
        opened.set(key, descriptor);

        return descriptor;
    }

    /** Read a subprocess's output stream, empty for one it does not pipe. */
    static #readable(stream: ReadableStream<Uint8Array> | number | undefined | null) {
        return stream instanceof ReadableStream
            ? stream
            : new ReadableStream<Uint8Array>({ start: (controller) => controller.close() });
    }

    /** Read a standard stream of Node's process, at its file descriptor, as an output. */
    static #output(stream: NodeJS.WriteStream, descriptor: number): Output {
        return {
            write: (chunk) =>
                new Promise((resolve, reject) => {
                    stream.write(chunk, (error) => (error ? reject(error) : resolve()));
                }),
            writeSync: (chunk) => {
                // write every byte, pausing while a non-blocking pipe is full, as sonic-boom does
                let rest = typeof chunk === "string" ? Buffer.from(chunk) : chunk;
                while (rest.byteLength > 0) {
                    try {
                        rest = rest.subarray(writeSync(descriptor, rest));
                    } catch (error) {
                        // rethrow anything but a full pipe
                        if (
                            !(error instanceof Error && "code" in error && error.code === "EAGAIN")
                        ) {
                            throw error;
                        }
                        Bun.sleepSync(FULL_PIPE_PAUSE_MILLISECONDS);
                    }
                }
            },
            // ask the descriptor, as Node's isTTY is absent off a terminal
            isTerminal: isatty(descriptor),
            get columns() {
                return stream.isTTY ? stream.columns : undefined;
            },
            get rows() {
                return stream.isTTY ? stream.rows : undefined;
            },
        };
    }

    /** Read a subprocess's input sink as a writable, refusing writes to an unpiped input. */
    static #sink(sink: FileSink | number | undefined | null): WritableStream<Uint8Array> {
        return new WritableStream<Uint8Array>({
            write: async (chunk) => {
                if (typeof sink !== "object" || sink === null) {
                    throw new TypeError("the subprocess's standard input is not piped");
                }
                await sink.write(chunk);
                await sink.flush();
            },
            close: async () => {
                if (typeof sink === "object" && sink !== null) {
                    await sink.end();
                }
            },
        });
    }

    /** Read a host failure of a signal as the processes' failure. */
    static refusal(error: unknown, action: string): unknown {
        // pass on a failure without an error code
        if (!(error instanceof Error) || !("code" in error) || typeof error.code !== "string") {
            return error;
        }

        // refuse by the error code, keeping the host's failure as the cause
        const message = `cannot ${action}: ${error.code}`;
        if (error.code === "ESRCH") {
            return ProcessError.of("FILE_NOT_FOUND", message, { cause: error });
        } else if (error.code === "EPERM") {
            return ProcessError.of("PERMISSION_DENIED", message, { cause: error });
        } else {
            return ProcessError.of("PROCESS_BROKEN", message, { cause: error });
        }
    }
}
