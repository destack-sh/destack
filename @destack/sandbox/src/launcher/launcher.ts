import { dirname, join, sep } from "node:path";
import { SandboxManager, getDefaultWritePaths } from "@anthropic-ai/sandbox-runtime";
import { getApplySeccompBinaryPath } from "@anthropic-ai/sandbox-runtime/dist/sandbox/generate-seccomp-filter.js";
import {
    type Environment,
    HostAddress,
    type OperatingSystem,
    type Process,
    FileSystemError,
    ProcessError,
    type Signal,
    type Subprocess,
} from "@destack/environment";
import { Uuid } from "@destack/schema";
import { TelemetryScope } from "@destack/telemetry";
import { SandboxError } from "../error/index.ts";
import {
    LauncherRequest,
    type SandboxExit,
    type SandboxLimits,
    type SandboxOptions,
} from "../sandbox/message.ts";
import { SandboxTool } from "../sandbox/tools.ts";
import { SyscallFilter } from "./filter.ts";

/** The macOS service delivering file events, which file watchers such as a bundler's read. */
const FILE_EVENTS_SERVICE = "com.apple.FSEvents";

/** The system files every process reads, by platform. */
export const RUNTIME_PATHS: Partial<Record<OperatingSystem, readonly string[]>> = {
    darwin: [
        "/System/Library",
        "/usr/lib",
        "/usr/share",
        "/bin",
        "/private/var/select/sh",
        "/dev/null",
        "/dev/urandom",
    ],
    linux: [
        "/usr",
        "/bin",
        "/lib",
        "/lib64",
        "/etc/ld.so.cache",
        "/etc/ld.so.conf",
        "/etc/ld.so.conf.d",
    ],
};

/** The ports upstream's relays listen at inside the Linux sandbox, HTTP then SOCKS. */
const RELAY_PORTS = [3128, 1080] as const;

/** The checks of the relays before a start fails, one each 10 ms: 10 s, past any loaded host. */
const RELAY_CHECKS = 1000;

/** Cgroup v2 mount root on Linux. */
const CGROUP_ROOT = "/sys/fs/cgroup";

/** Cgroup v2 controllers required for sandbox resource limits. */
const CGROUP_CONTROLLERS = "+memory +cpu +pids";

/** Maximum wait for a killed sandbox cgroup to drain before removing it (5 s). */
const CGROUP_DRAIN_ATTEMPTS = 500;

/**
 * The memory all sandboxes together leave to the server and the system, 1.5 GiB.
 *
 * The server needs about 256 MiB and 128 MiB for each of 8 open spaces, the system 256 MiB.
 */
const RESERVED_MEMORY = 1536 * 1024 * 1024;

/** The descriptor bubblewrap reads the system call filter from, one digit as `dash` requires. */
const FILTER_DESCRIPTOR = 8;

/** A delegated Linux cgroup v2 leaf directory enforcing one sandbox's resource limits. */
export class SandboxCgroup {
    /** Absolute path to the leaf cgroup directory under `/sys/fs/cgroup`. */
    readonly directory: string;

    /** Wrap an existing leaf cgroup directory path. */
    constructor(directory: string) {
        this.directory = directory;
    }

    /** Remove empty sandbox-* leaf cgroup directories left behind by a killed launcher. */
    static async pruneOrphans(
        environment: Environment<"files">,
        scope?: TelemetryScope,
        root: string = CGROUP_ROOT,
    ): Promise<number> {
        // locate the pool of this process's sandboxes
        const { files } = environment;
        const pool = await SandboxCgroup.pool(environment, root);
        if (pool === undefined) {
            return 0;
        }

        // remove empty sandbox-* directories; active ones with live processes fail rmdir
        const entries = await files.readDirectory(pool).catch(() => []);
        let removed = 0;
        for (const entry of entries) {
            if (!entry.name.startsWith("sandbox-")) {
                continue;
            }
            const target = join(pool, entry.name);
            const procs = await files.readTextFile(join(target, "cgroup.procs")).catch(() => "");
            if (procs.trim() !== "") {
                continue;
            }
            const ok = await files
                .remove(target, { recursive: false, force: false })
                .then(() => true)
                .catch(() => false);
            if (ok) {
                removed += 1;
            }
        }
        if (removed > 0) {
            scope?.log.info("destack.sandbox.cgroup.pruned", {
                "destack.sandbox.cgroup.count": removed,
            });
        }

        return removed;
    }

    /** Locate the cgroup of all sandboxes beside this process, or nothing without cgroup v2. */
    static async pool(
        environment: Environment<"files">,
        root: string = CGROUP_ROOT,
    ): Promise<string | undefined> {
        // read this process's cgroup, which the service manager may place in a subgroup
        const raw = await environment.files.readTextFile("/proc/self/cgroup").catch(() => "");
        const relative = /^0::\/*(.*)$/mu.exec(raw)?.[1];

        return relative === undefined
            ? undefined
            : join(root, relative.replace(/(^|\/)server$/u, ""), "sandboxes");
    }

    /** Create a leaf cgroup v2 directory with memory, swap, CPU, and task limits in the pool. */
    static async create(
        limits: SandboxLimits,
        environment: Environment<"files" | "host">,
        root: string = CGROUP_ROOT,
        scope?: TelemetryScope,
    ): Promise<SandboxCgroup> {
        // locate the pool of this process's sandboxes
        const { files, host, random } = environment;
        const pool = await SandboxCgroup.pool(environment, root);
        if (pool === undefined) {
            throw SandboxError.of(
                "START_BROKEN",
                "cannot apply sandbox limits: Linux cgroup v2 hierarchy is unavailable",
            );
        }
        const parentDirectory = dirname(pool);
        const cgroupDirectory = join(pool, `sandbox-${Uuid.v4(random)}`);

        // enable controllers on the delegated parent
        try {
            await files.writeTextFile(
                join(parentDirectory, "cgroup.subtree_control"),
                CGROUP_CONTROLLERS,
            );
        } catch (error) {
            scope?.log.warn("destack.sandbox.cgroup.subtree_control_failed", {
                "destack.sandbox.cgroup": parentDirectory,
                "error.message": error instanceof Error ? error.message : String(error),
            });
        }

        // limit the memory of all sandboxes together, then this one's resources
        const memory = Math.max(host.memory / 2, host.memory - RESERVED_MEMORY);
        try {
            await files.mkdir(pool, { recursive: true });
            await files.writeTextFile(join(pool, "memory.max"), `${Math.floor(memory)}\n`);
            await files.writeTextFile(join(pool, "cgroup.subtree_control"), CGROUP_CONTROLLERS);
            await files.mkdir(cgroupDirectory);
            await files.writeTextFile(
                join(cgroupDirectory, "memory.max"),
                `${limits.memoryBytes}\n`,
            );
            await files.writeTextFile(join(cgroupDirectory, "memory.swap.max"), "0\n");
            await files.writeTextFile(
                join(cgroupDirectory, "cpu.max"),
                `${Math.round(limits.cpuPercent * 1000)} 100000\n`,
            );
            await files.writeTextFile(join(cgroupDirectory, "pids.max"), `${limits.maxTasks}\n`);
        } catch (error) {
            await files.remove(cgroupDirectory, { force: true }).catch(() => {});
            const detail = error instanceof Error ? error.message : String(error);
            throw SandboxError.of(
                "START_BROKEN",
                `cannot apply sandbox limits in '${pool}': ${detail}`,
            );
        }

        return new SandboxCgroup(cgroupDirectory);
    }

    /** Build the spawn argv, passing cgroup path and command as positional arguments. */
    static command(wrapped: string, cgroup?: SandboxCgroup): [string, ...string[]] {
        if (cgroup !== undefined) {
            return [
                "/bin/sh",
                "-c",
                'printf "%s\\n" "$$" > "$1/cgroup.procs" && exec /bin/sh -c "$2"',
                "sh",
                cgroup.directory,
                wrapped,
            ];
        }

        return ["/bin/sh", "-c", wrapped];
    }

    /** Kill surviving descendants, wait until empty, and remove the cgroup directory. */
    async remove(environment: Environment<"files">, scope?: TelemetryScope): Promise<void> {
        // kill all processes in the cgroup and wait until cgroup.procs is empty before rmdir
        const { files, clock } = environment;
        // ignore ENOENT when the cgroup already disappeared as its last process exited
        await files.writeTextFile(join(this.directory, "cgroup.kill"), "1\n").catch(() => {});
        let isDrained = false;
        for (let attempt = 0; attempt < CGROUP_DRAIN_ATTEMPTS; attempt += 1) {
            const procs = await files
                .readTextFile(join(this.directory, "cgroup.procs"))
                .catch(FileSystemError.absent);
            if (procs === undefined || procs.trim() === "") {
                isDrained = true;
                break;
            }
            await clock.sleep(10);
        }
        if (!isDrained) {
            scope?.log.warn("destack.sandbox.cgroup.drain_timeout", {
                "destack.sandbox.cgroup": this.directory,
            });
        }
        try {
            await files.remove(this.directory, { force: true });
        } catch (error) {
            scope?.log.warn("destack.sandbox.cgroup.remove_failed", {
                "destack.sandbox.cgroup": this.directory,
                "error.message": error instanceof Error ? error.message : String(error),
            });
        }
    }
}

/** Run one sandbox manager under a private parent connection. */
export async function runLauncher(
    environment: Environment<"process" | "host" | "files">,
): Promise<void> {
    // reject direct invocation without the supervising process and its temporary directory
    const { host, process } = environment;
    const { parent } = process;
    const temporary = process.variables["CLAUDE_CODE_TMPDIR"];
    if (parent === undefined || temporary === undefined) {
        throw SandboxError.of("START_BROKEN", "sandbox launcher requires a parent connection");
    }
    const request = Promise.withResolvers<SandboxOptions>();
    const stopped = new AbortController();
    const scope = TelemetryScope.of(import.meta.destack.package, environment.telemetry);
    let child: Subprocess | undefined;
    let cgroup: SandboxCgroup | undefined;
    let exit: SandboxExit | undefined;
    let gracePeriod = 0;
    let isConnected = true;
    let isExited = false;
    parent.disconnected
        .then(() => {
            isConnected = false;
            stopped.abort();
            request.reject(SandboxError.of("START_BROKEN", "sandbox parent disconnected"));
        })
        .catch(reportError);
    using _terminated = process.on("SIGTERM", () => stopped.abort());
    using _interrupted = process.on("SIGINT", () => stopped.abort());
    using _received = parent.on((received) => {
        // stop on a request the launcher protocol has no shape for, reporting it to the parent
        const parsed = LauncherRequest.safeParse(received);
        if (!parsed.success) {
            request.reject(
                SandboxError.of(
                    "START_BROKEN",
                    "launcher request does not match the launcher protocol",
                ),
            );
            stopped.abort();

            return;
        }
        const message = parsed.data;
        if (message.type === "start") {
            request.resolve(message.options);
        } else if (message.type === "stop") {
            gracePeriod = message.gracePeriod;
            stopped.abort();
        }
    });
    try {
        // find a release's own tools
        const options = await request.promise;
        const ripgrep = SandboxTool.path("ripgrep", process, host.os);
        const socat = SandboxTool.path("socat", process, host.os);
        const seccomp = SandboxTool.path("seccomp", process, host.os);

        // require the system files of this platform, and on Linux the seccomp helper bwrap runs
        const runtime = RUNTIME_PATHS[host.os];
        const helper = host.os === "linux" ? getApplySeccompBinaryPath(seccomp) : undefined;
        if (runtime === undefined || helper === null) {
            throw SandboxError.of(
                "HOST_UNSUPPORTED",
                `sandboxing on host '${host.os}' is not supported`,
            );
        }

        // list the folders and files the process reads and writes
        const read = [
            ...runtime,
            ...(helper === undefined ? [] : [helper]),
            ...(socat === undefined ? [] : [socat]),
            options.executable,
            ...options.read,
        ];
        const write = [...options.write, temporary];
        const nested = host.os === "linux" ? await nestedFolders(read, write, environment) : [];

        // filter the system calls on Linux
        const bubblewrap = host.os === "linux" ? process.which("bwrap") : undefined;
        if (host.os === "linux" && bubblewrap === undefined) {
            throw SandboxError.of("TOOL_NOT_FOUND", "sandbox tool 'bwrap' not found");
        }
        const program =
            bubblewrap === undefined
                ? undefined
                : await writeBubblewrap(bubblewrap, temporary, environment);

        // configure a fresh manager with no access to other application state
        await SandboxManager.initialize(
            {
                ...(ripgrep === undefined ? {} : { ripgrep: { command: ripgrep } }),
                ...(socat === undefined ? {} : { socatPath: socat }),
                ...(program === undefined ? {} : { bwrapPath: program }),
                ...(seccomp === undefined ? {} : { seccomp: { applyPath: seccomp } }),
                filesystem: {
                    denyRead: ["/", ...nested],
                    allowRead: [...read, ...write],
                    allowWrite: write,
                    denyWrite: [
                        ...getDefaultWritePaths().filter((path) => !path.startsWith("/dev/")),
                        CGROUP_ROOT,
                    ],
                },
                network: launcherNetworkConfiguration(options, host.os, temporary),
            },
            undefined,
            false,
        );
        stopped.signal.throwIfAborted();

        // quote each argument before upstream embeds the command in its shell invocation
        const quoted = [options.executable, ...options.arguments].map(quote).join(" ");
        const waiting = host.os === "linux" ? relayWait() : "";
        const command = `${waiting}export NO_PROXY= no_proxy=; exec ${quoted}`;
        const wrapped = await SandboxManager.wrapWithSandbox(
            command,
            "/bin/sh",
            undefined,
            stopped.signal,
        );

        // limit the resources on a server
        if (host.os === "linux" && options.limits !== undefined) {
            cgroup = await SandboxCgroup.create(options.limits, environment, CGROUP_ROOT, scope);
        }
        const workload = process.spawn(SandboxCgroup.command(wrapped, cgroup), {
            workingDirectory: options.directory,
            variables: options.environment,
            isDetached: true,
            stdin: "inherit",
            stdout: "inherit",
            stderr: "inherit",
        });
        child = workload;
        const completed = workload.exited.then((code): SandboxExit => {
            isExited = true;
            const { signal } = workload;

            return signal === undefined ? { code, signal: null } : { code: null, signal };
        });
        parent.send({ type: "ready" });

        // ask the workload to stop when the parent stops or disconnects, then kill its process group
        const grace = new AbortController();
        const stop = () => {
            void terminate(workload, isExited, options.executable, environment).catch(
                (error: unknown) => parent.send({ type: "error", message: String(error) }),
            );
            void environment.clock.sleep(gracePeriod, grace.signal).then(
                () => signalGroup(workload, isExited, "SIGKILL", process),
                () => undefined,
            );
        };
        stopped.signal.addEventListener("abort", stop, { once: true });
        if (stopped.signal.aborted) {
            stop();
        }
        exit = await completed;
        grace.abort();
        stopped.signal.removeEventListener("abort", stop);
    } catch (error) {
        if (child) {
            signalGroup(child, isExited, "SIGKILL", process);
        }
        if (isConnected) {
            parent.send({
                type: "error",
                message: error instanceof Error ? error.message : String(error),
            });
        }
        process.exitCode = 1;
    } finally {
        // report completion only after killing and removing any cgroup and releasing proxies
        try {
            if (cgroup !== undefined) {
                await cgroup.remove(environment, scope);
            }
            await SandboxManager.reset();
            if (exit && isConnected) {
                parent.send({ type: "exit", exit });
            }
        } finally {
            if (isConnected) {
                parent.disconnect();
            }
        }
    }
}

/** Build the sandbox-runtime network configuration from launcher options. */
export function launcherNetworkConfiguration(
    options: Pick<SandboxOptions, "network" | "sockets" | "listening" | "isPublicOnly">,
    os: OperatingSystem,
    temporary: string,
) {
    const deniedDomains: string[] = [];

    return {
        allowedDomains: [...options.network],
        deniedDomains,
        ...(options.isPublicOnly
            ? { deniedResolvedAddresses: [...HostAddress.privateNetworks] }
            : {}),
        allowUnixSockets: [...options.sockets, temporary],
        // allow Unix sockets on Linux, bounded by the sandbox's mounts and network namespace
        allowAllUnixSockets: os === "linux",
        // bind loopback ports for the workload's own processes when it may serve
        allowLocalBinding: options.listening === "loopback",
        // watch readable files through macOS file events, as Linux's inotify watches them in the mounts
        allowMachLookup: [FILE_EVENTS_SERVICE],
    };
}

/**
 * List the folders to deny on Linux for the writable paths below readable folders.
 *
 * Upstream mounts readable folders over the writable paths below them, and mounts what it allows
 *  in a denied folder after both.
 */
export async function nestedFolders(
    read: readonly string[],
    write: readonly string[],
    environment: Environment<"files">,
): Promise<string[]> {
    // look at each writable path once
    const { files } = environment;
    const folders = new Set<string>();
    for (const path of write) {
        // skip a path outside every readable folder, and a missing one, which upstream skips
        const isNested = read.some((folder) => path.startsWith(`${folder}${sep}`));
        if (!isNested || !(await files.exists(path))) {
            continue;
        }

        // deny a folder itself, and the folder around a file
        const { kind } = await files.stat(path);
        const folder = kind === "directory" ? path : dirname(path);
        if (folder !== path && read.includes(folder)) {
            throw SandboxError.of(
                "START_BROKEN",
                `cannot write file '${path}' in the readable folder '${folder}' on Linux`,
            );
        }
        folders.add(folder);
    }

    return [...folders];
}

/** Write the shell command that waits until upstream's relays listen, else fails. */
export function relayWait({
    tables = ["/proc/net/tcp", "/proc/net/tcp6"],
    checks = RELAY_CHECKS,
}: {
    readonly tables?: readonly string[];
    readonly checks?: number;
} = {}): string {
    // write each port as the kernel's socket tables do, whose state of a listening socket is 0A
    const ports = RELAY_PORTS.map((port) => port.toString(16).toUpperCase().padStart(4, "0"));

    return `listens() {
    for table in ${tables.map(quote).join(" ")}; do
        [ -r "$table" ] || continue
        while read -r _ local _ state _; do
            case "$local $state" in *":$1 0A") return 0 ;; esac
        done < "$table"
    done
    return 1
}
checks=0
until ${ports.map((port) => `listens ${port}`).join(" && ")}; do
    checks=$((checks + 1))
    if [ "$checks" -gt ${checks} ]; then
        echo "sandbox relays do not listen" >&2
        exit 1
    fi
    /bin/sleep 0.01
done
`;
}

/** Ask the workload itself to stop: its process group on macOS, its processes on Linux. */
async function terminate(
    child: Subprocess,
    isExited: boolean,
    executable: string,
    environment: Environment<"process" | "host" | "files">,
): Promise<void> {
    // leave an exited workload, and signal its process group on macOS, where it runs in place
    const { process, files, host } = environment;
    if (isExited) {
        return;
    } else if (host.os !== "linux") {
        signalGroup(child, isExited, "SIGTERM", process);

        return;
    }

    // signal each process below bubblewrap running the workload's executable, as bubblewrap forwards no signal
    // TODO #Cleanup: signal the workload alone once sandbox-runtime forwards signals through bubblewrap
    const target = await files.realPath(executable);
    for (const id of await descendants(child.id, environment)) {
        const running = await files.realPath(`/proc/${id}/exe`).catch(FileSystemError.absent);
        if (running === target) {
            signalProcess(id, "SIGTERM", process);
        }
    }
}

/** List the processes below a process, as Linux lists each one's children in procfs. */
async function descendants(id: number, environment: Environment<"files">): Promise<number[]> {
    // read the process's children, none once it exited
    const listed = await environment.files
        .readTextFile(`/proc/${id}/task/${id}/children`)
        .catch(FileSystemError.absent);
    const children = (listed ?? "")
        .split(" ")
        .filter((each) => each !== "")
        .map(Number);

    // add each child's own descendants
    const below = await Promise.all(children.map((child) => descendants(child, environment)));

    return [...children, ...below.flat()];
}

/** Write a program that runs bubblewrap with the system call filter, returning its path. */
export async function writeBubblewrap(
    bubblewrap: string,
    directory: string,
    environment: Environment<"files" | "host">,
): Promise<string> {
    // write the filter for this architecture
    const { files, host } = environment;
    const filter = join(directory, "filter.bpf");
    await files.writeFile(filter, new SyscallFilter(host.architecture).encode());

    // open the filter for bubblewrap, which closes it before the workload starts
    const program = join(directory, "bwrap");
    const options = `--seccomp ${FILTER_DESCRIPTOR} "$@" ${FILTER_DESCRIPTOR}<${quote(filter)}`;
    const script = `#!/bin/sh\nexec ${quote(bubblewrap)} ${options}\n`;
    await files.writeTextFile(program, script, { mode: 0o700 });

    return program;
}

/** Preserve one literal shell argument. */
function quote(value: string): string {
    return `'${value.replaceAll("'", "'\\''")}'`;
}

/** Signal the workload's process group, leaving an exited one, whose group id may be reused. */
function signalGroup(child: Subprocess, isExited: boolean, signal: Signal, process: Process): void {
    if (!isExited) {
        signalProcess(-child.id, signal, process);
    }
}

/** Signal a process, or a group by its negated id, accepting one already gone. */
function signalProcess(id: number, signal: Signal, process: Process): void {
    try {
        process.kill(id, signal);
    } catch (error) {
        // accept gone processes, which macOS reports as not permitted for exited, unreaped ones
        const isGone =
            ProcessError.is(error, "FILE_NOT_FOUND") || ProcessError.is(error, "PERMISSION_DENIED");
        if (!isGone) {
            throw error;
        }
    }
}
