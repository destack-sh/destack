import type { Clock } from "../clock/clock.ts";
import type { Scheduler } from "../scheduler/scheduler.ts";
import type { SimulationRuntime } from "../simulation/runtime.ts";
import { ProcessError } from "./error.ts";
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
    Subprocess,
    type TerminalSize,
    type FailureListener,
} from "./process.ts";

/** The memory a simulated machine has for more work: 8 GB, which admits two warm compilers. */
const AVAILABLE_MEMORY_BYTES = 8 * 1024 ** 3;

/** The threads a simulated machine runs at once: 4, as a CI runner has. */
const AVAILABLE_PARALLELISM = 4;

/** The process a simulation gives a node: its arguments, variables and working directory. */
export interface ProcessOptions {
    /** The arguments after the executable and the script. */
    readonly arguments: readonly string[];
    /** The environment variables. */
    readonly variables: Readonly<Record<string, string>>;
    /** The working directory, as the node's files see it. */
    readonly workingDirectory: string;
    /** The process identifier. */
    readonly id: number;
    /** The user the process runs as, absent on Windows. */
    readonly userId: number | undefined;
    /** The path of the running executable. */
    readonly executable: string;
    /** The path of the script the runtime runs, a release program's bundle. */
    readonly script: string;
    /** The runtime running the process. */
    readonly runtime: Runtime;
    /** The channel to the parent process, absent when no parent connected it. */
    readonly parent?: ProcessChannel;
    /** The bytes or stream the standard input reads, none by default. */
    readonly stdin?: Uint8Array<ArrayBuffer> | ReadableStream<Uint8Array>;
    /** The terminal the standard streams run on, a pipe when absent. */
    readonly terminal?: TerminalSize;
}

/** A node's process: given values, written output, raised signals and real children. */
export class SimulatedProcess implements Process {
    /** The arguments after the executable and the script. */
    readonly arguments: readonly string[];
    /** The environment variables. */
    readonly variables: Readonly<Record<string, string>>;
    /** The working directory. */
    readonly workingDirectory: string;
    /** The process identifier. */
    readonly id: number;
    /** When the process started, in UTC epoch milliseconds on the node's clock. */
    readonly startedAt: number;
    /** The user the process runs as, absent on Windows. */
    readonly userId: number | undefined;
    /** The path of the running executable. */
    readonly executable: string;
    /** The path of the script the runtime runs, a release program's bundle. */
    readonly script: string;
    /** The runtime running the process. */
    readonly runtime: Runtime;
    /** The channel to the parent process, absent when no parent connected it. */
    readonly parent: ProcessChannel | undefined;
    /** The standard input, reading the given stream or bytes once. */
    readonly stdin: Input;
    /** The standard output, written into its chunks. */
    readonly stdout: Output & { readonly chunks: Uint8Array[] };
    /** The standard error, written into its chunks. */
    readonly stderr: Output & { readonly chunks: Uint8Array[] };
    /** The exit code the process ended with, absent while it runs. */
    exitCode: number | undefined;
    /** The listeners of each signal. */
    readonly #listeners = new Map<Signal, Set<() => void>>();
    /** The listeners of failures nothing caught. */
    readonly #failures = new Set<FailureListener>();
    /** The runtime, whose host process starts the children and loads the modules. */
    readonly #runtime: Pick<SimulationRuntime, "host" | "which">;
    /** The scheduler each child's long operations count on. */
    readonly #scheduler: Scheduler;
    /** The ids of the children the node started that have not exited. */
    readonly #children = new Set<number>();

    /** The host's module loader, as modules load into the one host process. */
    get loader(): ModuleLoader {
        return this.#host.loader;
    }

    /** Start a node's process now from given values. */
    constructor(
        options: ProcessOptions,
        node: { readonly scheduler: Scheduler; readonly clock: Pick<Clock, "now"> },
        runtime: Pick<SimulationRuntime, "host" | "which">,
    ) {
        // keep the runtime
        this.#runtime = runtime;

        // store the given values
        this.arguments = options.arguments;
        this.variables = options.variables;
        this.workingDirectory = options.workingDirectory;
        this.id = options.id;
        this.userId = options.userId;
        this.executable = options.executable;
        this.script = options.script;
        this.runtime = options.runtime;
        this.parent = options.parent;
        this.startedAt = node.clock.now();
        this.#scheduler = node.scheduler;

        // read the given stream on standard input, else the given bytes then its end, and write output into chunks
        const { stdin, terminal } = options;
        const isTerminal = terminal !== undefined;
        const readable =
            stdin instanceof ReadableStream
                ? stdin
                : new ReadableStream<Uint8Array>({
                      start(controller) {
                          if (stdin !== undefined) {
                              controller.enqueue(stdin);
                          }
                          controller.close();
                      },
                  });
        this.stdin = {
            readable,
            isTerminal,
            setRawMode: () => {
                // refuse a pipe, as a real process does
                if (!isTerminal) {
                    throw new TypeError("standard input is invalid: not a terminal");
                }
            },
        };
        this.stdout = SimulatedProcess.#output(terminal);
        this.stderr = SimulatedProcess.#output(terminal);
    }

    /** Read the runtime's host process, refusing a runtime without, such as a page. */
    get #host(): Process {
        if (this.#runtime.host === undefined) {
            throw new TypeError("this runtime runs no host processes");
        }

        return this.#runtime.host;
    }

    /** Find a command on the process's search path, on the host's files. */
    which(command: string): string | undefined {
        return this.#runtime.which(command, this.variables["PATH"]);
    }

    /** Report whether the host's loader finds a shared library. */
    hasLibrary(name: string): Promise<boolean> {
        return this.#host.hasLibrary(name);
    }

    /** Call a listener on each signal until the subscription disposes. */
    on(signal: Signal, listener: () => void): Disposable {
        // add the listener to the signal's
        const listeners = this.#listeners.get(signal) ?? new Set();
        listeners.add(listener);
        this.#listeners.set(signal, listeners);

        return { [Symbol.dispose]: () => listeners.delete(listener) };
    }

    /** Send a signal to the node, a child it started, or that child's group by its negated id. */
    kill(id: number, signal: Signal = "SIGTERM"): void {
        // deliver a signal to the node's listeners
        if (id === this.id) {
            this.raise(signal);
        }
        // signal a real child, refusing any other host process
        else if (this.#children.has(Math.abs(id))) {
            this.#host.kill(id, signal);
        } else {
            throw ProcessError.of(
                "PROCESS_NOT_FOUND",
                `process '${id}' not found: it is not this node or a running child`,
            );
        }
    }

    /** Call a listener on each failure the node raises, leaving the host's failures to the host. */
    onFailure(listener: FailureListener): Disposable {
        this.#failures.add(listener);

        return { [Symbol.dispose]: () => this.#failures.delete(listener) };
    }

    /** Deliver a failure nothing caught to its listeners, settling once they did. */
    async fail(error: unknown): Promise<void> {
        await Promise.all(
            [...this.#failures].map(async (listener) => await listener(error, "uncaught")),
        );
    }

    /** Read the CPU time and memory the node used, none, as its work runs in the host's process. */
    usage(): ProcessUsage {
        return { user: 0, system: 0, memory: 0 };
    }

    /** Read the simulated machine's memory for more work, the same at every run. */
    availableMemory(): number {
        return AVAILABLE_MEMORY_BYTES;
    }

    /** Read the simulated machine's threads, the same at every run. */
    availableParallelism(): number {
        return AVAILABLE_PARALLELISM;
    }

    /** Deliver a signal to its listeners, as the operating system does. */
    raise(signal: Signal): void {
        for (const listener of this.#listeners.get(signal) ?? []) {
            listener();
        }
    }

    /** End the process with an exit code, failing the work that called it. */
    exit(code = 0): never {
        this.exitCode = code;

        throw new Error(`the process exited with code ${code}`);
    }

    /** Kill every child the node started, as their parent's end does. */
    release(): void {
        for (const id of this.#children) {
            this.#host.kill(id, "SIGKILL");
        }
    }

    /** Start a real child with the node's variables, counting it as its option says. */
    spawn(command: readonly string[], options: SpawnOptions = {}): Subprocess {
        return this.#adopt(
            this.#host.spawn(command, this.#options(options)),
            SimulatedProcess.#isService(options),
        );
    }

    /** Run a real command to completion as one operation, with the node's variables. */
    run(command: readonly string[], options: CommandOptions = {}): Promise<SubprocessOutput> {
        return this.#scheduler.run(() => this.#host.run(command, this.#options(options)), {
            isLong: true,
        });
    }

    /** Start a command connected to this process by a channel. */
    fork(
        command: readonly string[],
        options: SpawnOptions = {},
    ): Subprocess & { readonly channel: ProcessChannel } {
        return this.#adopt(
            this.#host.fork(command, this.#options(options)),
            SimulatedProcess.#isService(options),
        );
    }

    /** Count a child as the node's until it exits, its exit and reads as long operations. */
    #adopt<Child extends Subprocess>(child: Child, isService: boolean): Child {
        // know the child's id while it runs
        this.#children.add(child.id);
        const forget = () => this.#children.delete(child.id);
        child.exited.then(forget, forget);

        // leave a service as it is, as time moves while it runs
        if (isService) {
            return child;
        }

        // wait for each read of its output and for its exit outside the long order,
        //  as a child blocks writing one stream while the world waits on the other
        const exited = this.#scheduler.waitUntil(child.exited, { isOrdered: false });
        const stdout = this.#readable(child.stdout);
        const stderr = this.#readable(child.stderr);

        // return it with the waited streams and exit, its output read through them
        const adopted: Child = {
            ...child,
            stdout,
            stderr,
            exited,
            get signal() {
                return child.signal;
            },
            output: () => Subprocess.output(adopted),
        };

        return adopted;
    }

    /** Read whether a child serves while time moves: when said so, or when detached. */
    static #isService(options: SpawnOptions): boolean {
        return options.isService ?? options.isDetached === true;
    }

    /** Read a child's stream on demand, each read outside the long order, as the child may wait. */
    #readable(stream: ReadableStream<Uint8Array>): ReadableStream<Uint8Array> {
        const reader = stream.getReader();

        return new ReadableStream<Uint8Array>(
            {
                pull: async (controller) => {
                    // pass each chunk on, closing at the end
                    const read = reader.read();
                    const { done, value } = await this.#scheduler.waitUntil(read, {
                        isOrdered: false,
                    });
                    if (done) {
                        controller.close();
                    } else {
                        controller.enqueue(value);
                    }
                },
                cancel: (reason) => reader.cancel(reason),
            },
            { highWaterMark: 0 },
        );
    }

    /** Default a child's working directory and variables to the process's. */
    #options(options: SpawnOptions): SpawnOptions {
        return {
            ...options,
            workingDirectory: options.workingDirectory ?? this.workingDirectory,
            variables: options.variables ?? this.variables,
        };
    }

    /** Make an output that stores what is written to it. */
    static #output(terminal: TerminalSize | undefined): Output & { readonly chunks: Uint8Array[] } {
        // store a copy of each chunk written, at once
        const chunks: Uint8Array[] = [];
        const encoder = new TextEncoder();
        const writeSync = (chunk: string | Uint8Array) => {
            chunks.push(typeof chunk === "string" ? encoder.encode(chunk) : chunk.slice());
        };

        return {
            write: async (chunk) => writeSync(chunk),
            writeSync,
            isTerminal: terminal !== undefined,
            columns: terminal?.columns,
            rows: terminal?.rows,
            chunks,
        };
    }
}
