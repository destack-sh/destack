# @destack/sandbox

Launch processes with operating system filesystem and network restrictions.

## Overview

`@destack/sandbox` is process isolation over `@anthropic-ai/sandbox-runtime`, with Seatbelt on macOS and bubblewrap on Linux.
You start a process that can access only what `SandboxOptions` grants.

1. **Options**: grant paths, hosts and sockets with `SandboxOptions`.
2. **Sandboxes**: start a restricted process with `Sandbox.start`, and read and write the standard streams of the process.
3. **Errors**: check why a sandbox fails with `SandboxError`.

For example, this is how you run an application that reads its code, writes its storage and calls one API.

```ts
import { BunEnvironment } from "@destack/environment/bun";
import { Sandbox } from "@destack/sandbox";

// start the application with its grants
const environment = BunEnvironment.system;
await using sandbox = await Sandbox.start(
    {
        executable: environment.process.executable,
        arguments: ["run", "--no-env-file", "/application/main.ts"],
        directory: "/application",
        environment: {},
        read: ["/application"],
        write: ["/storage"],
        network: ["api.example.com"],
        sockets: [],
        listening: "denied",
        isPublicOnly: false,
    },
    environment,
);

// read the output and the exit
const output = await new Response(sandbox.stdout).text();
const exit = await sandbox.exited;
```

## Reference

### Options

`Sandbox.start` takes `SandboxOptions`: the paths, hosts and sockets a process may use beyond the executable and the system's runtime files.
Paths are absolute and without globs, and `network` takes host names, `*.` wildcards or IP addresses with an optional port.

```ts excerpt src/sandbox/message.ts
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
```

Each platform restricts the process with its own mechanisms.

| Restriction  | Linux                                             | macOS                        |
| ------------ | ------------------------------------------------- | ---------------------------- |
| files        | a mount namespace with the granted paths          | a Seatbelt profile           |
| network      | a network namespace, with a proxy to the hosts    | a Seatbelt profile and proxy |
| processes    | a process namespace                               |                              |
| system calls | a seccomp filter that allows the calls in a list  |                              |
| `limits`     | a cgroup per sandbox, in one with a limit for all |                              |

### Sandboxes

A `Sandbox` is one running process under its grants; `await using` stops the process group at the end of the scope.
The process serves the host on `Sandbox.socket`, and finds the socket path in `DESTACK_SERVER_SOCKET`.

```ts excerpt src/sandbox/sandbox.ts
export class Sandbox implements AsyncDisposable {
    /** Start a process under the grants of `options`, with a private `TMPDIR`. */
    static start(
        options: SandboxOptions,
        environment: Environment<"files" | "process" | "host">,
    ): Promise<Sandbox>;
    /** The standard input of the process. */
    readonly stdin: WritableStream<Uint8Array>;
    /** The standard output of the process. */
    readonly stdout: ReadableStream<Uint8Array>;
    /** The standard error of the process. */
    readonly stderr: ReadableStream<Uint8Array>;
    /** The exit after cleanup, rejecting on a launcher or cleanup failure. */
    readonly exited: Promise<SandboxExit>;
    /** The socket the process serves the host on, also in `DESTACK_SERVER_SOCKET`. */
    readonly socket: string;
    /** Stop the process group after `gracePeriod`, and release the proxies. */
    stop(gracePeriod = STOP_TIMEOUT_MILLISECONDS): Promise<SandboxExit>;
}
```

`Sandbox.exited` resolves with the exit `code`, or with the `signal` that ended the process.

```ts
import { BunEnvironment } from "@destack/environment/bun";
import { Sandbox, type SandboxOptions } from "@destack/sandbox";

declare const options: SandboxOptions;

// start a server that listens on loopback, and send the server one line
await using server = await Sandbox.start(
    { ...options, listening: "loopback" },
    BunEnvironment.system,
);
const writer = server.stdin.getWriter();
await writer.write(new TextEncoder().encode("start\n"));
await writer.close();
```

### Errors

`Sandbox.start` and `Sandbox.stop` throw a `SandboxError` when the host cannot sandbox a process, or the process fails to start or stop.
`SandboxError.is` checks the reason, such as `"TOOL_NOT_FOUND"` on a Linux host without `bubblewrap`, `ripgrep` or `socat`.

```ts
import { SandboxError } from "@destack/sandbox/error";

declare const error: unknown;

const isMissingTool = SandboxError.is(error, "TOOL_NOT_FOUND");
```

Each reason points to one fix: install a tool, change the host, or correct the options.

| Reason                   | When                                                                   |
| ------------------------ | ---------------------------------------------------------------------- |
| `"TOOL_NOT_FOUND"`       | `bubblewrap`, `ripgrep` or `socat` is missing on Linux                 |
| `"HOST_UNSUPPORTED"`     | the operating system has no sandbox, or the sandbox runtime refuses it |
| `"GRACE_PERIOD_INVALID"` | `Sandbox.stop` receives a grace period below 0 or over five minutes    |
| `"START_BROKEN"`         | a path is relative or has a glob, or the process does not start        |
| `"STOP_BROKEN"`          | the process group or the proxies do not stop                           |
