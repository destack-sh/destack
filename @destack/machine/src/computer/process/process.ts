import { Failure } from "@destack/error";
import { TelemetryScope } from "@destack/telemetry";
import { Bookmark } from "@destack/object/client";
import { join } from "node:path";
import { fileURLToPath } from "node:url";
import type { Environment, FileLock } from "@destack/environment";
import { Release } from "@destack/update/release";
import { MachineHome } from "./home.ts";
import { waitAborted } from "@destack/environment";
import { type LoopbackEndpoint, ENDPOINT_FILE, LOCK_FILE, Loopback } from "./endpoint.ts";
import { MachineError } from "../../error/index.ts";
import { Autostart } from "../autostart/index.ts";

/** The host starting and stopping a machine: its files, processes, servers and platform. */
export type MachineHost = Environment<"files" | "process" | "host" | "server">;

/** The environment the machine runs with: system values and its configuration, no credentials. */
const ENVIRONMENT = [
    "HOME",
    "USERPROFILE",
    "PATH",
    "SystemRoot",
    "SYSTEMROOT",
    "WINDIR",
    "LOCALAPPDATA",
    "APPDATA",
    "TMPDIR",
    "TMP",
    "TEMP",
    "XDG_RUNTIME_DIR",
    "LANG",
    "LC_ALL",
    "DESTACK_PROFILE",
    "DESTACK_UNIVERSE_ORIGIN",
    "DESTACK_PORT",
    "DESTACK_ENDPOINT",
    "DESTACK_DATABASE_URL",
    "DESTACK_RELAY",
    "DESTACK_ROLES",
    "DESTACK_DISTRIBUTION",
    "DESTACK_UPDATE_URL",
];

/** The permissions of the machine's private state directory: the person's alone. */
const PRIVATE_MODE = 0o700;

/** The permissions of the endpoint file, whose token only the person reads. */
export const ENDPOINT_MODE = 0o600;

// TODO #Incomplete: measure a cold first start and state it as this bound's source
/** How long a machine's start may take, in milliseconds: a cold start, or another client's. */
export const START_TIMEOUT_MILLISECONDS = 15_000;

/** The start of the line that tells why a program crashed. */
const CRASH = "error: ";

/** How long a stop may take to drain and close storage and telemetry, in milliseconds. */
const STOP_TIMEOUT_MILLISECONDS = 15000;

/** The socket a starting client listens at for the machine's notification that it serves. */
const READY_SOCKET = "ready.sock";

/** The file whose lock lets one launcher at a time start the directory's machine. */
export const START_LOCK_FILE = "machine.start.lock";

/** The file in the machine's directory its output goes to. */
const LOG_FILE = "machine.log";

/** The version of the program this process runs. */
const VERSION = import.meta.destack.package.version;

/** The file a machine locks beside its directory's lock, named by its process identifier. */
const PROCESS_FILE = /^machine\.(\d+)\.lock$/u;

/** How a machine's start stands once its caller stops waiting. */
type StartOutcome = "serving" | "exited" | "starting";

/** The machine process of a state directory: its launch, its loopback and its stop. */
export class MachineProcess {
    /** The machine's private state directory. */
    readonly directory: string;
    /** The host starting and stopping the machine. */
    readonly environment: MachineHost;
    /** The owner's loopback connection to the running machine. */
    readonly loopback: Loopback;
    /** The machine's log file. */
    readonly log: string;

    /** The telemetry of the launches and shutdowns. */
    readonly #scope: TelemetryScope;

    /** Address the machine process of a state directory. */
    constructor(directory: string, environment: MachineHost) {
        // take the directory, its log, the environment, its telemetry and the loopback
        this.directory = directory;
        this.environment = environment;
        this.log = join(directory, LOG_FILE);
        this.#scope = TelemetryScope.of(import.meta.destack.package, environment.telemetry);
        this.loopback = new Loopback(directory, environment, new Bookmark());
    }

    /** Address the machine process of the current release home. */
    static current(environment: MachineHost): MachineProcess {
        return new MachineProcess(MachineHome.current(environment).directory, environment);
    }

    /** Recognize connection failures retained by the service client's transport error. */
    static isUnavailable(error: unknown): boolean {
        // recognize a stopped machine
        if (MachineError.is(error)) {
            return error.reason === "MACHINE_UNAVAILABLE";
        }
        // look through the transport error's cause
        else if (error instanceof Error && error.cause !== undefined) {
            return MachineProcess.isUnavailable(error.cause);
        }
        // refuse anything else
        else {
            return false;
        }
    }

    /** Create the machine's private state directory before its process starts. */
    async createDirectory(): Promise<void> {
        const { files, host } = this.environment;
        await files.mkdir(this.directory, { recursive: true, mode: PRIVATE_MODE });
        if (host.os !== "win32") {
            await files.chmod(this.directory, PRIVATE_MODE);
        }
    }

    /** Start a detached machine, returning its computer record when already running. */
    start(
        signal: AbortSignal,
        program = this.environment.process.script,
        executable = this.environment.process.executable,
        isStandalone = this.environment.process.runtime.isStandalone,
    ): Promise<Awaited<ReturnType<Loopback["computer"]>> | undefined> {
        return this.#scope.span("destack.machine.launch", {}, () =>
            this.#start(program, executable, isStandalone, signal),
        );
    }

    /** Start a detached machine unless one of this version answers, one launch at a time. */
    async #start(
        program: string,
        executable: string,
        isStandalone: boolean,
        signal: AbortSignal,
    ): Promise<Awaited<ReturnType<Loopback["computer"]>> | undefined> {
        // reuse an authenticated machine of this version that is already running
        const current = await this.#running(signal);
        if (current?.version === VERSION) {
            return current;
        }

        // recheck once the startup lock is ours, joining a machine that still starts
        await using _startup = await this.#startup(signal);
        const running = (await this.#running(signal)) ?? (await this.#join(signal));

        // reuse a machine of this version
        if (running?.version === VERSION) {
            return running;
        }
        // stop a machine of another version
        else if (running !== undefined) {
            await this.stop();
        }

        // let the OS supervisor start a registered machine
        const autostart = await Autostart.of(this.directory, this.environment);
        if (autostart.isSupervised && (await autostart.isRegistered())) {
            await this.#listen(signal, this.log, async () => {
                await autostart.start();

                return undefined;
            });
        }
        // launch one detached otherwise
        else {
            await this.#launch(isStandalone ? undefined : program, executable, signal);
        }

        return undefined;
    }

    /** Stop a running machine and start one in its place, one launch at a time. */
    async replace(
        signal: AbortSignal,
        log: string | undefined,
        start: () => Promise<AbortSignal | undefined>,
    ): Promise<void> {
        // stop the running machine once the startup lock is ours, joining one that still starts
        await using _startup = await this.#startup(signal);
        const running = (await this.#running(signal)) ?? (await this.#join(signal));
        if (running !== undefined) {
            await this.stop();
        }

        // start the caller's machine
        await this.#listen(signal, log, start);
    }

    /** Take the lock that lets one launcher at a time start a machine in the directory. */
    async #startup(signal: AbortSignal): Promise<FileLock> {
        await this.createDirectory();

        const path = join(this.directory, START_LOCK_FILE);

        return await this.environment.files.lock(path, "exclusive", { signal });
    }

    /** Stop the machine and wait until it releases its database and process lock. */
    stop(): Promise<void> {
        return this.#scope.span("destack.machine.shutdown", {}, () => this.#stop());
    }

    /** Stop the machine through its supervisor or loopback, then wait for its lock. */
    async #stop(): Promise<void> {
        // stop OS supervision before waiting for the process to release its database
        const autostart = await Autostart.of(this.directory, this.environment);
        if (autostart.isSupervised && (await autostart.isRegistered())) {
            await autostart.stop();
            try {
                await this.loopback.stop();
            } catch (error) {
                if (!MachineProcess.isUnavailable(error)) {
                    throw error;
                }
            }
        }
        // stop the machine through its loopback otherwise
        else {
            await this.loopback.stop();
        }

        // observe completion without forcing a process to exit
        await this.#awaitStop();
    }

    /** Wait until no machine holds the directory's process lock, failing after the stop timeout. */
    async #awaitStop(): Promise<void> {
        // take the lock once its holder lets it go, and give it back
        try {
            const lock = await this.environment.files.lock(
                join(this.directory, LOCK_FILE),
                "exclusive",
                { signal: this.environment.clock.timeout(STOP_TIMEOUT_MILLISECONDS) },
            );
            await lock.close();
        } catch (cause) {
            if (
                cause instanceof Error &&
                (cause.name === "TimeoutError" || cause.name === "AbortError")
            ) {
                const seconds = STOP_TIMEOUT_MILLISECONDS / 1000;
                throw MachineError.of(
                    "STOP_BROKEN",
                    `machine did not stop within ${seconds} seconds`,
                    { cause },
                );
            }
            throw cause;
        }
    }

    /** End a machine that has its lock but does not answer, reporting whether there was one. */
    async end(): Promise<boolean> {
        // find none where the lock is free
        if (await this.#isFree()) {
            return false;
        }

        // pause the OS supervision, which would start it again
        const autostart = await Autostart.of(this.directory, this.environment);
        if (autostart.isSupervised && (await autostart.isRegistered())) {
            await autostart.stop();
        }

        // refuse a machine of an earlier version, which recorded no process
        const holder = await this.#holder();
        if (holder === undefined && !(await this.#isFree())) {
            throw MachineError.of(
                "STOP_BROKEN",
                "cannot stop the machine: it does not answer, and its process is unknown",
            );
        }

        // ask its process to end
        if (holder !== undefined) {
            this.environment.process.kill(holder);
        }
        try {
            await this.#awaitStop();
        } catch (error) {
            // kill it where it goes on, as one waiting on the system's keychain dialog hears nothing
            const remaining = await this.#holder();
            if (!MachineError.is(error, "STOP_BROKEN") || remaining === undefined) {
                throw error;
            }
            this.environment.process.kill(remaining, "SIGKILL");
            await this.#awaitStop();
        }

        return true;
    }

    /** Check whether no machine has the directory's lock. */
    async #isFree(): Promise<boolean> {
        // find it free where no machine ever ran
        const { files } = this.environment;
        const path = join(this.directory, LOCK_FILE);
        if (!(await files.exists(path))) {
            return true;
        }

        // take it and give it back
        const lock = await files.tryLock(path, "exclusive");
        await lock?.close();

        return lock !== undefined;
    }

    /** Read the identifier of the process that has the directory, absent where none is recorded. */
    async #holder(): Promise<number | undefined> {
        for (const [path, id] of await this.#processes()) {
            // skip a file whose process ended, as the system then freed its lock
            const lock = await this.environment.files.tryLock(path, "exclusive");
            if (lock === undefined) {
                return id;
            }
            await lock.close();
        }

        return undefined;
    }

    /** List the files of the processes that took the directory, each with its identifier. */
    async #processes(): Promise<(readonly [path: string, id: number])[]> {
        const entries = await this.environment.files.readDirectory(this.directory);

        return entries.flatMap(({ name }) => {
            const id = PROCESS_FILE.exec(name)?.[1];

            return id === undefined ? [] : [[join(this.directory, name), Number(id)] as const];
        });
    }

    /** Take the directory for this process until the cleanup closes, refusing a second machine. */
    async claim(cleanup: AsyncDisposableStack): Promise<void> {
        // take the directory's lock
        const { files, process } = this.environment;
        await this.createDirectory();
        const lock = await files.tryLock(join(this.directory, LOCK_FILE), "exclusive");
        if (lock === undefined) {
            throw MachineError.of(
                "MACHINE_BLOCKED",
                "cannot start the Destack machine: already running",
            );
        }
        cleanup.defer(() => lock.close());

        // lock a file with this process's identifier, so a stop finds the process while it lives
        for (const [path] of await this.#processes()) {
            await files.remove(path, { force: true });
        }
        const path = join(this.directory, `machine.${process.id}.lock`);
        const identified = await files.lock(path, "exclusive");
        cleanup.defer(async () => {
            await identified.close();
            await files.remove(path, { force: true });
        });

        // drop the endpoint a stopped process left
        await files.remove(join(this.directory, ENDPOINT_FILE), { force: true });
    }

    /** Write the endpoint file atomically, removing it once the cleanup closes. */
    async publish(cleanup: AsyncDisposableStack, published: LoopbackEndpoint): Promise<void> {
        // replace this process's file through a temporary file
        const { files } = this.environment;
        const endpoint = join(this.directory, ENDPOINT_FILE);
        const temporary = `${endpoint}.${this.environment.process.id}`;
        await files.writeTextFile(temporary, JSON.stringify(published), {
            mode: ENDPOINT_MODE,
            createNew: true,
        });
        cleanup.defer(() => files.remove(temporary, { force: true }));
        await files.rename(temporary, endpoint);
        cleanup.defer(() => files.remove(endpoint));

        // notify a starting client listening at the ready socket, which none may be
        const ready = join(this.directory, READY_SOCKET);
        if (await files.exists(ready)) {
            await this.#notify(ready);
        }
    }

    /** Notify the client listening at a ready socket. */
    async #notify(ready: string): Promise<void> {
        // connect and close at once, which the listener reads as the notification
        const socket = this.environment.network.connect({ unix: ready });
        try {
            await socket.opened;
            await socket.close();
        } catch (error) {
            // log a socket its client left behind
            if (!Failure.isUnavailable(error)) {
                throw error;
            }
            this.#scope.log.info("destack.machine.ready.unheard", {
                "error.message": error instanceof Error ? error.message : String(error),
            });
        }
    }

    /** Launch one detached process while its caller has the startup lock. */
    async #launch(
        program: string | undefined,
        executable: string,
        signal: AbortSignal,
    ): Promise<void> {
        // pass the system values and the configuration on, and no credentials
        const { process } = this.environment;
        const passed = ENVIRONMENT.flatMap((name) => {
            const value = process.variables[name];

            return value === undefined ? [] : [[name, value] as const];
        });
        const variables = {
            DESTACK_DIRECTORY: this.directory,
            // run source at the version of its caller
            ...(program === undefined
                ? {}
                : { DESTACK_VERSION: import.meta.destack.package.version }),
            ...Object.fromEntries(passed),
        };
        const runArguments =
            program === undefined
                ? Release.arguments("machine")
                : [
                      "run",
                      "--preload",
                      fileURLToPath(import.meta.resolve("@destack/package/bun/preload")),
                      "--no-env-file",
                      program,
                      ...Release.arguments("machine"),
                  ];

        // start the machine, which goes on starting where its caller stops waiting
        const output = { file: this.log };
        await this.#listen(signal, this.log, async () => {
            // spawn it in its own directory, writing to its log, independently of the terminal
            const spawned = process.spawn([executable, ...runArguments], {
                isDetached: true,
                workingDirectory: this.directory,
                stdin: "ignore",
                stdout: output,
                stderr: output,
                variables,
            });

            // end the wait once it exits
            const exited = new AbortController();
            void spawned.exited.then(
                () => exited.abort(),
                (error: unknown) => exited.abort(error),
            );

            return exited.signal;
        });
    }

    /** Wait for a machine that still starts, returning its record, or for one that stops. */
    async #join(
        signal: AbortSignal,
    ): Promise<Awaited<ReturnType<Loopback["computer"]>> | undefined> {
        // wait until it serves or lets its lock go
        const waiting = new AbortController();
        try {
            const outcome = await this.#hear(signal, async () => {
                // end the wait for one that serves since the caller looked
                const ended = new AbortController();
                if ((await this.#running(signal)) !== undefined) {
                    ended.abort();
                }
                // end the wait once its lock is free
                else {
                    const path = join(this.directory, LOCK_FILE);
                    const locking = { signal: waiting.signal };
                    void this.environment.files
                        .lock(path, "exclusive", locking)
                        .then((lock) => lock.close())
                        .then(
                            () => ended.abort(),
                            (error: unknown) => ended.abort(error),
                        );
                }

                return ended.signal;
            });
            if (outcome === "starting") {
                throw await this.#refuse(outcome, this.log, signal.reason);
            }
        } finally {
            waiting.abort();
        }

        return await this.#running(signal);
    }

    /**
     * Start a machine once the last one lets its lock go, and wait until it serves or exits.
     *
     * The log is the file the machine's output goes to, absent when it goes to the caller's output.
     */
    async #listen(
        signal: AbortSignal,
        log: string | undefined,
        start: () => Promise<AbortSignal | undefined>,
    ): Promise<void> {
        // make the machine's directory, then wait for the last machine to stop
        await this.createDirectory();
        await this.#awaitStop();

        // start it, refusing one that exits or takes longer than its caller waits
        const outcome = await this.#hear(signal, start);
        if (outcome !== "serving") {
            throw await this.#refuse(outcome, log, signal.reason);
        }
    }

    /** Hear how a machine's start goes until it serves, it ends or the caller stops waiting. */
    async #hear(
        signal: AbortSignal,
        start: () => Promise<AbortSignal | undefined>,
    ): Promise<StartOutcome> {
        // listen at the ready socket in the machine's directory
        const { files, server } = this.environment;
        const path = join(this.directory, READY_SOCKET);
        await files.remove(path, { force: true });
        const ready = Promise.withResolvers<void>();
        const listener = await server.socket({
            unix: path,
            accept: (socket) => {
                // hear the machine once it closes its end, which it does right after it connects
                socket.closed.then(() => ready.resolve(), reportError);
            },
        });

        // start it, then wait for its notification, its exit or the caller's abort
        try {
            const exited = (await start()) ?? new AbortController().signal;
            const stopping = AbortSignal.any([signal, exited]);
            await Promise.race([ready.promise, waitAborted(stopping)]);

            return exited.aborted ? "exited" : stopping.aborted ? "starting" : "serving";
        } finally {
            await listener.stop();
            await files.remove(path, { force: true });
        }
    }

    /** Describe a start that does not serve, with the last line of the machine's log. */
    async #refuse(
        outcome: Exclude<StartOutcome, "serving">,
        log: string | undefined,
        cause: unknown,
    ): Promise<Error> {
        // point at the last line the machine logged, or at the caller's output
        const { files, host } = this.environment;
        const lines =
            log !== undefined && (await files.exists(log)) ? await files.readTextFile(log) : "";
        const written = lines.trimEnd().split("\n");
        const crash =
            outcome === "exited" ? written.findLast((line) => line.startsWith(CRASH)) : undefined;
        const last = crash ?? written.at(-1) ?? "";
        const output =
            log === undefined ? "read its lines above" : `its log '${log}' ends with '${last}'`;

        // name the dialog macOS may show the person meanwhile
        const dialog = host.os === "darwin" ? ", or macOS asks for access to its keychain" : "";

        return MachineError.of(
            "START_BROKEN",
            outcome === "exited"
                ? `cannot start Destack: ${output}`
                : `machine is still starting${dialog}: stop it with 'destack self stop', ${output}`,
            { cause },
        );
    }

    /** Read the record of the machine that answers, absent for a stopped machine. */
    async #running(
        signal: AbortSignal,
    ): Promise<Awaited<ReturnType<Loopback["computer"]>> | undefined> {
        try {
            return await this.loopback.computer(signal);
        } catch (error) {
            if (!MachineProcess.isUnavailable(error)) {
                throw error;
            }

            return undefined;
        }
    }
}
