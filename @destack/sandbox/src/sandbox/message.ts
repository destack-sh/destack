import { schema } from "@destack/schema";

/** Resource ceiling enforced on a Linux sandbox process tree via cgroups v2. */
export const SandboxLimits = schema.object({
    /** Maximum resident memory in bytes (e.g. 512 MiB). */
    memoryBytes: schema.number().int().positive(),
    /** Maximum CPU share in percent of one core (e.g. 100 = 1 vCPU). */
    cpuPercent: schema.number().int().positive(),
    /** Maximum tasks/threads in the sandbox tree (e.g. 64, stops fork bombs). */
    maxTasks: schema.number().int().positive(),
});
/** Resource ceiling enforced on a Linux sandbox process tree via cgroups v2. */
export type SandboxLimits = schema.Infer<typeof SandboxLimits>;

/** Explicit process inputs and host-approved access. */
export const SandboxOptions = schema.object({
    /** The absolute path of the executable. */
    executable: schema.string().min(1),
    /** The arguments, passed unchanged. */
    arguments: schema.array(schema.string()),
    /** The absolute working directory. */
    directory: schema.string().min(1),
    /** The whole environment of the process (no host variable is inherited). */
    environment: schema.record(schema.string(), schema.string()),
    /** The absolute paths the process reads, beside the executable and the runtime files. */
    read: schema.array(schema.string()),
    /** The absolute files and directories the process writes (and reads). */
    write: schema.array(schema.string()),
    /** The hosts the process calls through the filtering proxy, each with an optional port. */
    network: schema.array(
        schema.string().superRefine((entry, context) => {
            if (entry === "*" || entry.startsWith("*:")) {
                context.addIssue({
                    code: "custom",
                    message: `network entry '${entry}' is not allowed: must name a host, '*.domain', or IP address`,
                });
            }
        }),
    ),
    /** The extra Unix sockets the process connects to. */
    sockets: schema.array(schema.string()),
    /** Where the process listens: `"denied"`, or `"loopback"` for loopback ports. */
    listening: schema.enum(["denied", "loopback"]),
    /** Whether to deny private and non-global resolved IP addresses in the network proxy. */
    isPublicOnly: schema.boolean(),
    /** Optional cgroups v2 resource ceiling enforced on Linux servers. */
    limits: SandboxLimits.exactOptional(),
});
/** Explicit process inputs and host-approved access. */
export type SandboxOptions = schema.Infer<typeof SandboxOptions>;

/** Process termination reported after sandbox cleanup. */
export const SandboxExit = schema.object({
    /** The exit code, `null` when a signal ended the process. */
    code: schema.int().nullable(),
    /** The signal that ended the process, by name (or by number without a name), else `null`. */
    signal: schema.union([schema.string().min(1), schema.int()]).nullable(),
});
/** Process termination reported after sandbox cleanup. */
export type SandboxExit = schema.Infer<typeof SandboxExit>;

/** Parent commands accepted by one launcher. */
export const LauncherRequest = schema.discriminatedUnion("type", [
    schema.object({
        /** Start with fixed permissions. */
        type: schema.literal("start"),
        /** Authorized launch inputs. */
        options: SandboxOptions,
    }),
    schema.object({
        /** Stop this workload. */
        type: schema.literal("stop"),
        /** Graceful shutdown duration in milliseconds. */
        gracePeriod: schema.int().min(0),
    }),
]);

/** Launcher lifecycle messages over its private parent connection. */
export const LauncherMessage = schema.discriminatedUnion("type", [
    schema.object({
        /** The command that applies OS restrictions has spawned. */
        type: schema.literal("ready"),
    }),
    schema.object({
        /** The workload has terminated. */
        type: schema.literal("exit"),
        /** Process termination. */
        exit: SandboxExit,
    }),
    schema.object({
        /** Startup or cleanup failed. */
        type: schema.literal("error"),
        /** Failure description. */
        message: schema.string(),
    }),
]);
