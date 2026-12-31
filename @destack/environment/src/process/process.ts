/** The environment variable with the socket a sandboxed process serves its host on. */
export const SERVER_SOCKET_VARIABLE = "DESTACK_SERVER_SOCKET";

/** The POSIX signals a process sends, and listens for all but SIGKILL. */
export type Signal =
    | "SIGHUP"
    | "SIGINT"
    | "SIGQUIT"
    | "SIGKILL"
    | "SIGTERM"
    | "SIGUSR1"
    | "SIGUSR2"
    | "SIGWINCH";

/** A terminal's size in character cells. */
export interface TerminalSize {
    /** The columns of a line. */
    readonly columns: number;
    /** The lines of a screen. */
    readonly rows: number;
}

/** A terminal's size in character cells. */
export const TerminalSize = {
    /** The VT100's 80 by 24 cells, which terminals still open at. */
    VT100: { columns: 80, rows: 24 } satisfies TerminalSize,
};

/** Where a subprocess's standard stream goes: a pipe, the parent's own, nowhere, or a file. */
export type StandardStream =
    | "pipe"
    | "inherit"
    | "ignore"
    | {
          /** The file it reads, or appends to, created with mode 0600 when missing. */
          readonly file: string;
      };

/** A standard stream a process reads. */
export interface Input {
    /** The bytes it reads. */
    readonly readable: ReadableStream<Uint8Array>;
    /** Whether a terminal is attached. */
    readonly isTerminal: boolean;
    /** Read a terminal's keys one at a time without echo, or its lines again, refusing a pipe. */
    readonly setRawMode: (isRaw: boolean) => void;
}

/** A standard stream a process writes. */
export interface Output {
    /** Write text as UTF-8, or bytes, settling once the stream took them. */
    readonly write: (chunk: string | Uint8Array) => Promise<void>;
    /** Write text as UTF-8, or bytes, at once, throwing on a failed write. */
    readonly writeSync: (chunk: string | Uint8Array) => void;
    /** Call a listener on each failed write, such as EPIPE once the reader left. */
    readonly onFailure: (listener: (error: Error) => void) => Disposable;
    /** Whether a terminal is attached. */
    readonly isTerminal: boolean;
    /** The terminal's width in characters as it stands now, absent without a terminal or a size. */
    readonly columns: number | undefined;
    /** The terminal's height in lines as it stands now, absent without a terminal or a size. */
    readonly rows: number | undefined;
}

/** The runtime running a process, as Bun describes itself. */
export interface Runtime {
    /** The Git revision of the runtime's build, as `Bun.revision` has it. */
    readonly revision: string;
    /** Whether the executable is a standalone program, as `Bun.isStandaloneExecutable` says. */
    readonly isStandalone: boolean;
}

/** A process's module loader: how it resolves specifiers, and the modules it defines. */
export interface ModuleLoader {
    /** Resolve a specifier from a directory to the file the process loads for it. */
    readonly resolve: (specifier: string, directory: string) => string;
    /** Define the module answering a specifier with its exports, once per exports. */
    readonly define: (specifier: string, exports: Readonly<Record<string, unknown>>) => void;
}

/** How a subprocess starts. */
export interface SpawnOptions {
    /** The working directory, the parent's by default. */
    readonly workingDirectory?: string;
    /** The environment variables, the parent's by default. */
    readonly variables?: Readonly<Record<string, string>>;
    /** Where its standard input comes from, nowhere by default. */
    readonly stdin?: StandardStream;
    /** Where its standard output goes, a pipe by default. */
    readonly stdout?: StandardStream;
    /** Where its standard error goes, the parent's by default. */
    readonly stderr?: StandardStream;
    /** Kill the subprocess once it aborts. */
    readonly signal?: AbortSignal;
    /** Run it in its own process group, unwaited, its streams ignored by default. */
    readonly isDetached?: boolean;
    /** Whether it serves while a world's time moves, its life not keeping the world's time. */
    readonly isService?: boolean;
    /** The nonzero exit codes that report an outcome, such as a linter's findings. */
    readonly outcomes?: readonly number[];
}

/** How a command runs to completion: its input, and where and with which variables it runs. */
export interface CommandOptions extends Pick<
    SpawnOptions,
    "workingDirectory" | "variables" | "signal"
> {
    /** The text or bytes written to its standard input, none by default. */
    readonly input?: string | Uint8Array;
}

/** How a failure reached the process: nothing caught it, or code reported it with `reportError`. */
export type FailureKind = "uncaught" | "reported";

/** A listener on a process's failures, told how each arrived. */
export type FailureListener = (error: unknown, kind: FailureKind) => Promise<void> | void;

/** The CPU time a process used, in seconds, by mode. */
export interface ProcessUsage {
    /** The time spent running the process's own code. */
    readonly user: number;
    /** The time the system spent on the process's behalf. */
    readonly system: number;
    /** The process's resident memory, in bytes. */
    readonly memory: number;
}

/** A monitor of how late the process's event loop runs a repeated timer. */
export interface EventLoopMonitor {
    /** Read the longest time between two timer runs since the last reset, in seconds, and reset. */
    readonly reset: () => number;
}

/** A message channel between a process and its parent, alike on both ends. */
export interface ProcessChannel {
    /** Send a message to the other end. */
    readonly send: (message: unknown) => void;
    /** Call a listener on each message from the other end until the subscription disposes. */
    readonly on: (listener: (message: unknown) => void) => Disposable;
    /** Close the channel. */
    readonly disconnect: () => void;
    /** Settles once the channel closed, from either end or as the child exited. */
    readonly disconnected: Promise<void>;
}

/** A running child process, as Bun's `Subprocess` has it. */
export interface Subprocess {
    /** The process identifier. */
    readonly id: number;
    /** The bytes sent to its standard input, open when piped. */
    readonly stdin: WritableStream<Uint8Array>;
    /** The bytes of its standard output, empty unless piped. */
    readonly stdout: ReadableStream<Uint8Array>;
    /** The bytes of its standard error, empty unless piped. */
    readonly stderr: ReadableStream<Uint8Array>;
    /** Settles with the exit code once it exited. */
    readonly exited: Promise<number>;
    /** The signal that ended it, by name or by number if it has none, absent otherwise. */
    readonly signal: string | number | undefined;
    /** Send it a signal, SIGTERM by default. */
    readonly kill: (signal?: Signal) => void;
    /** Read its whole output once it exited, as Deno's `ChildProcess.output` does. */
    readonly output: () => Promise<SubprocessOutput>;
}

/** What a child process wrote and how it ended, as Deno's `CommandOutput` has it. */
export interface SubprocessOutput {
    /** The exit code. */
    readonly code: number;
    /** The signal that ended it, by name or by number if it has none, absent otherwise. */
    readonly signal: string | number | undefined;
    /** The bytes of its standard output, empty unless piped. */
    readonly stdout: Uint8Array;
    /** The bytes of its standard error, empty unless piped. */
    readonly stderr: Uint8Array;
}

/** Subprocesses. */
export const Subprocess = {
    /** Read a child's streams to their end beside its exit. */
    async output(
        child: Pick<Subprocess, "stdout" | "stderr" | "exited" | "signal">,
    ): Promise<SubprocessOutput> {
        const [stdout, stderr, code] = await Promise.all([
            new Response(child.stdout).bytes(),
            new Response(child.stderr).bytes(),
            child.exited,
        ]);

        return { code, signal: child.signal, stdout, stderr };
    },
};

/** The running process: its arguments, variables, standard streams, signals and children. */
export interface Process {
    /** The arguments after the executable and the script. */
    readonly arguments: readonly string[];
    /** The environment variables. */
    readonly variables: Readonly<Record<string, string>>;
    /** The working directory. */
    readonly workingDirectory: string;
    /** The process identifier. */
    readonly id: number;
    /** When the process started, in UTC epoch milliseconds. */
    readonly startedAt: number;
    /** The user the process runs as, absent on Windows, as `process.getuid` reads it. */
    readonly userId: number | undefined;
    /** The path of the running executable. */
    readonly executable: string;
    /** The path of the script the runtime runs, a release program's bundle. */
    readonly script: string;
    /** The runtime running the process. */
    readonly runtime: Runtime;
    /** The module loader, which resolves specifiers and defines modules. */
    readonly loader: ModuleLoader;
    /** Find a command on the process's search path, absent when none, as `Bun.which` does. */
    readonly which: (command: string) => string | undefined;
    /** Report whether the process's loader finds a shared library, as `dlopen` does. */
    readonly hasLibrary: (name: string) => Promise<boolean>;
    /** The standard input. */
    readonly stdin: Input;
    /** The standard output. */
    readonly stdout: Output;
    /** The standard error. */
    readonly stderr: Output;
    /** Call a listener on each signal until the subscription disposes. */
    readonly on: (signal: Signal, listener: () => void) => Disposable;
    /** Send a signal to a process by its id, or to a group by its negated id. */
    readonly kill: (id: number, signal?: Signal) => void;
    /** Tell a listener of each uncaught or reported failure; uncaught ones end the process. */
    readonly onFailure: (listener: FailureListener) => Disposable;
    /** Read the CPU time the process used so far, in seconds, by mode. */
    readonly usage: () => ProcessUsage;
    /** Monitor the event loop's delay from now on, as `perf_hooks.monitorEventLoopDelay` does. */
    readonly monitorEventLoop: () => EventLoopMonitor;
    /** Read how many threads the process may run at once, as `os.availableParallelism` does. */
    readonly availableParallelism: () => number;
    /** The exit code the process ends with once its work settles, absent until one is set. */
    exitCode: number | undefined;
    /** End the process with an exit code, zero by default. */
    readonly exit: (code?: number) => never;
    /** Start a child process from a command and its arguments. */
    readonly spawn: (command: readonly string[], options?: SpawnOptions) => Subprocess;
    /** Run a command to completion and read its whole output, as Deno's `Command.output` does. */
    readonly run: (
        command: readonly string[],
        options?: CommandOptions,
    ) => Promise<SubprocessOutput>;
    /** Start a command connected to this process by a channel. */
    readonly fork: (
        command: readonly string[],
        options?: SpawnOptions,
    ) => Subprocess & { readonly channel: ProcessChannel };
    /** The channel to the parent process, absent when no parent connected it. */
    readonly parent: ProcessChannel | undefined;
}

/** The running process: its arguments, variables, standard streams, signals and children. */
export const Process = {
    /**
     * Run as a process with some of its members replaced.
     *
     * A spread loses the getters and methods of a process's class, so this reads every member.
     * It reads no replaced stream, as reading one opens it.
     */
    with(process: Process, members: Partial<Process>): Process {
        // start children where the process works, with its variables
        const inherited = {
            workingDirectory: members.workingDirectory ?? process.workingDirectory,
            variables: members.variables ?? process.variables,
        };

        return {
            arguments: process.arguments,
            variables: process.variables,
            workingDirectory: process.workingDirectory,
            id: process.id,
            startedAt: process.startedAt,
            userId: process.userId,
            executable: process.executable,
            script: process.script,
            runtime: process.runtime,
            loader: process.loader,
            which: (command) => process.which(command),
            hasLibrary: (name) => process.hasLibrary(name),
            stdin: members.stdin ?? process.stdin,
            stdout: members.stdout ?? process.stdout,
            stderr: members.stderr ?? process.stderr,
            on: (signal, listener) => process.on(signal, listener),
            kill: (id, signal) => process.kill(id, signal),
            onFailure: (listener) => process.onFailure(listener),
            usage: () => process.usage(),
            monitorEventLoop: () => process.monitorEventLoop(),
            availableParallelism: () => process.availableParallelism(),
            exitCode: process.exitCode,
            exit: (code) => process.exit(code),
            spawn: (command, options) => process.spawn(command, { ...inherited, ...options }),
            run: (command, options) => process.run(command, { ...inherited, ...options }),
            fork: (command, options) => process.fork(command, { ...inherited, ...options }),
            parent: process.parent,
            ...members,
        };
    },
};
