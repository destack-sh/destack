# @destack/sandbox

Launch processes with operating system filesystem and network restrictions.

## Overview

`@destack/sandbox` is process isolation over `@anthropic-ai/sandbox-runtime`: Seatbelt on macOS, bubblewrap on Linux, and explicit grants.

1. **Grants**: list what a process may read, write and reach in `SandboxOptions`.
2. **Processes**: launch a restricted process with `Sandbox.start`, and talk to it through its streams.
3. **Failures**: tell why a sandbox did not start or stop with `SandboxError`.

For example, this is how you start an application that reads its code and writes its storage, then read its output.

```ts
import { BunEnvironment } from "@destack/environment/bun";
import { Sandbox } from "@destack/sandbox";

// run the application with read, write and network grants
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
    },
    environment,
);

// read what it wrote, and how it ended
const output = await new Response(sandbox.stdout).text();
const exit = await sandbox.exited;
```

## Reference

### Grants

`SandboxOptions` grants paths that are absolute without globs, and no host variable is inherited.

```ts
import type { SandboxOptions } from "@destack/sandbox";

// let a script read its directory, and reach one API on port 443
export const grants: Omit<SandboxOptions, "executable" | "arguments"> = {
    directory: "/work/script",
    environment: { LANG: "en_US.UTF-8" },
    read: ["/work/script"],
    write: [],
    network: ["api.example.com:443"],
    sockets: [],
    listening: "denied",
};
```

The executable and the system's runtime files are always readable.

| Option        | What it is                                                                                                          |
| ------------- | ------------------------------------------------------------------------------------------------------------------- |
| `executable`  | the executable's absolute path                                                                                      |
| `arguments`   | the arguments, passed unchanged                                                                                     |
| `directory`   | the working directory                                                                                               |
| `environment` | the process's whole environment                                                                                     |
| `read`        | the paths it reads, beside the executable and the system's runtime files                                            |
| `write`       | the files and directories it writes, and reads                                                                      |
| `network`     | the hosts it reaches through the filtering proxy: names, `*.` wildcards or IP addresses, each with an optional port |
| `sockets`     | the extra Unix sockets it may connect to                                                                            |
| `listening`   | `"denied"`, or `"loopback"` to listen on loopback ports                                                             |

### Processes

`Sandbox.start(options, environment)` launches the process with a private `TMPDIR`, and `Sandbox.stdin` writes to its standard input.

```ts
import { BunEnvironment } from "@destack/environment/bun";
import { Sandbox, type SandboxOptions } from "@destack/sandbox";

/** Start a process that may listen on loopback, and tell it to start. */
export async function startServer(options: SandboxOptions) {
    // launch the process with loopback listening
    const environment = BunEnvironment.system;
    await using runner = await Sandbox.start({ ...options, listening: "loopback" }, environment);

    // write one line to its input, then close it
    const writer = runner.stdin.getWriter();
    await writer.write(new TextEncoder().encode("start\n"));
    await writer.close();

    return await runner.exited;
}
```

The process serves its host on the socket the `"DESTACK_SERVER_SOCKET"` variable gives.

| Member                      | What it is                                                                             |
| --------------------------- | -------------------------------------------------------------------------------------- |
| `Sandbox.stdin`             | the process's standard input                                                           |
| `Sandbox.stdout`, `.stderr` | its standard output and error                                                          |
| `Sandbox.exited`            | resolves with its `SandboxExit` once cleaned up, `{ code, signal }`                    |
| `Sandbox.socket`            | the socket it serves its host on                                                       |
| `Sandbox.stop(gracePeriod)` | stops its process group after a grace period of at most five minutes, also on disposal |

### Failures

`SandboxError.is` tells a missing tool or an unsupported host from a broken start.
On Linux a sandbox needs `bubblewrap`, `ripgrep` and `socat`.

```ts
import { SandboxError } from "@destack/sandbox/error";

/** Tell whether a failure means the host lacks Linux's sandbox tools. */
export function isMissingTool(error: unknown) {
    return SandboxError.is(error, "TOOL_NOT_FOUND");
}
```
