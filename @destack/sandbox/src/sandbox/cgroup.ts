import { dirname, join } from "node:path";
import { type Environment, FileSystemError } from "@destack/environment";
import { Uuid } from "@destack/schema";
import type { TelemetryScope } from "@destack/telemetry";
import { SandboxError } from "../error/index.ts";
import type { SandboxLimits } from "./message.ts";

/** Cgroup v2 mount root on Linux. */
export const CGROUP_ROOT = "/sys/fs/cgroup";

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
