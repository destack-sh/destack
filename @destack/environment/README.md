# @destack/environment

Take every effect through one environment: time, randomness and the network, real or simulated.

## Overview

`@destack/environment` is every effect as one object: real environments for Bun, workerd and browsers, and seeded simulations for tests.

1. **Effects**: write code against an `Environment`, naming the host effects it needs in its type.
2. **Targets**: run it on `BunEnvironment`, `WorkerdEnvironment` or `BrowserEnvironment`.
3. **Simulations**: test it in a seeded `Simulation`, with faults as `SimulationStep`s.

For example, this is how you write code against an environment, then run it on Bun and in a simulation.

```ts
import type { Environment } from "@destack/environment";
import { BunEnvironment } from "@destack/environment/bun";
import { Simulation, SimulationOptions } from "@destack/environment/simulation";
import { BunSimulationRuntime } from "@destack/environment/simulation/bun";

/** Copy today's note to the backup folder a second later. */
export async function backUpNote(environment: Environment<"files">) {
    const text = await environment.files.readTextFile("/notes/today.md");
    await environment.clock.sleep(1000);
    await environment.files.writeTextFile("/backup/today.md", text);
}

// run it on the system
await backUpNote(BunEnvironment.system);

// run it in a simulation with files in memory, as the process's settings ask
await using simulation = new Simulation({
    ...SimulationOptions.of(BunEnvironment.system.process, new BunSimulationRuntime(), undefined),
    seed: 7,
    start: Date.UTC(2026, 10, 12),
    files: "memory",
});
await backUpNote(simulation.environment("host"));
```

## Reference

### Effects

An `Environment` holds every effect, each after a web or runtime API.

```ts
import type { Environment } from "@destack/environment";

/** Fetch a page within five seconds. */
export async function fetchPage(environment: Environment, url: string): Promise<string> {
    const response = await environment.network.fetch(
        new Request(url, { signal: environment.clock.timeout(5000) }),
    );

    return await response.text();
}
```

The last six are host effects, named in the type, such as `Environment<"files" | "process">`.

| Effect        | Verbs                                                                          | Prior art                           |
| ------------- | ------------------------------------------------------------------------------ | ----------------------------------- |
| `clock`       | `now`, `sleep`, `timeout`, `setTimeout`, `setInterval`                         | timers and `AbortSignal`            |
| `scheduler`   | `yield`, `run`, `task`, `waitUntil`                                            | the Prioritized Task Scheduling API |
| `random`      | `bytes`, `sequence`                                                            | `crypto.getRandomValues`            |
| `crypto`      | `digest`, `sign`, `verify`, `encrypt`, `decrypt`, …                            | WebCrypto's `SubtleCrypto`          |
| `network`     | `fetch`, `connect`, `websocket`, `resolve`                                     | `fetch`, Cloudflare's `connect`     |
| `compression` | `compress`, `decompress`                                                       | `CompressionStream`                 |
| `telemetry`   | `tracers`, `meters`, `loggers`, `propagator`, `context`                        | OpenTelemetry                       |
| `files`       | `readFile`, `writeFile`, `stat`, `readDirectory`, `rename`, `watch`, `lock`, … | Deno's file system API              |
| `process`     | `arguments`, `variables`, `spawn`, `run`, `fork`, `on`, `exit`                 | Deno's subprocess API               |
| `server`      | `http`, `socket`                                                               | `Bun.serve`                         |
| `host`        | `os`, `architecture`, `hostname`, `home`                                       | Node's `os`                         |
| `opener`      | `openUrl`                                                                      | the system's URL opener             |
| `workers`     | `start`                                                                        | Web Workers                         |

### Targets

Each target's `system` is the environment of the process it runs in.

```ts
import { WorkerdEnvironment } from "@destack/environment/workerd";

// log from a worker through its environment
WorkerdEnvironment.print("started");
```

The browser build runs `@destack/environment/baseline` first, which installs the web APIs a target browser lacks.

| Target               | Entry                          | Host effects                    |
| -------------------- | ------------------------------ | ------------------------------- |
| `BunEnvironment`     | `@destack/environment/bun`     | every one                       |
| `WorkerdEnvironment` | `@destack/environment/workerd` | none                            |
| `BrowserEnvironment` | `@destack/environment/browser` | `workers` and the browser's own |

### Simulations

#### Simulation

A `Simulation` runs nodes on one simulated clock, with seeded randomness and a faulty network.
Its clock moves only while the test waits, so a seed runs the same every time.

```ts
import { Simulation, SimulationOptions } from "@destack/environment/simulation";
import { BunEnvironment } from "@destack/environment/bun";
import { BunSimulationRuntime } from "@destack/environment/simulation/bun";

// cut two nodes apart for a minute
await using simulation = new Simulation({
    ...SimulationOptions.of(BunEnvironment.system.process, new BunSimulationRuntime(), undefined),
    seed: 7,
    start: Date.UTC(2026, 10, 12),
});
simulation.network.partition("ada", "grace");
await simulation.sleep(60_000);
```

`Simulation.image` saves the world's durable state, which `Simulation.restore` starts another from.

| Verb                                                                       | What it does                                                 |
| -------------------------------------------------------------------------- | ------------------------------------------------------------ |
| `Simulation.environment(node)`                                             | gives a node's environment, creating the node                |
| `Simulation.sleep(milliseconds)`, `Simulation.run(to)`                     | moves time, every timer firing on time                       |
| `Simulation.jump(to)`                                                      | moves time at once, such as a sleeping laptop waking         |
| `Simulation.idle()`                                                        | waits until no work is left                                  |
| `Simulation.waitUntil(condition, deadline)`                                | moves time until a condition holds                           |
| `Simulation.network.degrade({ drop, delay })`                              | drops and delays deliveries                                  |
| `Simulation.network.partition(left, right)`                                | cuts the network between two nodes                           |
| `Simulation.node(name).crash()`                                            | crashes a node, ending its work and breaking its connections |
| `Simulation.bump(node, by)`                                                | jumps a node's clock in a clock fault                        |
| `Simulation.take(step)`                                                    | takes one of its own steps                                   |
| `Simulation.mount(name, write)`, `Simulation.restored(name)`               | keeps durable state in the world's images, and reads it back |
| `Simulation.image(directory)`, `Simulation.restore(image, label, options)` | images the world, and starts another from the image          |

#### Steps

A simulation's own steps are `SimulationStep`s, keyed by their verb, and `SimulationStep.is` tells them from a driver's.

| Step                                      | What it does                               |
| ----------------------------------------- | ------------------------------------------ |
| `{ wait: milliseconds }`                  | runs the world for a while                 |
| `{ jump: milliseconds }`                  | moves the clock at once                    |
| `{ partition: [left, right] }`            | cuts the network between two nodes         |
| `{ heal: [left, right] }`, `{ heal: [] }` | joins two nodes again, or every pair       |
| `{ isolate: node }`, `{ rejoin: node }`   | cuts a node off from every other, and back |
| `{ crash: node }`                         | crashes a node                             |
| `{ degrade: { drop, delay } }`            | sets the faults every delivery meets       |
| `{ bump: { node, milliseconds } }`        | jumps a node's clock                       |

## Examples

### Append under a lock

`files.lock` takes a shared or exclusive lock other processes respect, released on disposal.
Writing a new file and renaming it over the old one replaces it at once.

```ts
import type { Environment } from "@destack/environment";

/** Append a line to a log that several processes write. */
export async function appendLine(environment: Environment<"files">, path: string, line: string) {
    // hold the log's lock while reading and writing it
    const { files } = environment;
    await using held = await files.lock(`${path}.lock`, "exclusive");
    const text = (await files.exists(path)) ? await files.readTextFile(path) : "";

    // write the next version beside it, then move it into place
    await files.writeTextFile(`${path}.next`, `${text}${line}\n`);
    await files.rename(`${path}.next`, path);
}
```

### Run a command

`process.spawn` starts a command, and `output` waits for its end and reads what it wrote.

```ts
import type { Environment } from "@destack/environment";

/** Read the working tree's status of a Git checkout. */
export async function readStatus(environment: Environment<"process">, directory: string) {
    const child = environment.process.spawn(["git", "status", "--short"], {
        workingDirectory: directory,
    });
    const { code, stdout } = await child.output();

    return code === 0 ? new TextDecoder().decode(stdout) : undefined;
}
```

### Break the network in a simulation

A simulation drops, delays and partitions messages between its nodes.

```ts
import { BunEnvironment } from "@destack/environment/bun";
import { Simulation, SimulationOptions } from "@destack/environment/simulation";
import { BunSimulationRuntime } from "@destack/environment/simulation/bun";

// start a world with a laptop and a host
const options = SimulationOptions.of(
    BunEnvironment.system.process,
    new BunSimulationRuntime(),
    undefined,
);
await using simulation = new Simulation({ ...options, seed: 7, start: Date.UTC(2026, 10, 12) });
const laptop = simulation.environment("laptop");
const host = simulation.environment("host");

// lose one message in a hundred, and cut the laptop off for five seconds
simulation.network.degrade({ drop: 0.01, delay: { least: 5, most: 80 } });
simulation.network.partition("laptop", "host");
await simulation.sleep(5000);
```

### Image a world

`image` writes a world's durable state, and `Simulation.restore` starts another world where it ended.

```ts
import { BunEnvironment } from "@destack/environment/bun";
import { Simulation, SimulationOptions } from "@destack/environment/simulation";
import { BunSimulationRuntime } from "@destack/environment/simulation/bun";

// run a minute with the laptop cut off
const options = SimulationOptions.of(
    BunEnvironment.system.process,
    new BunSimulationRuntime(),
    undefined,
);
await using simulation = new Simulation({ ...options, seed: 7, start: Date.UTC(2026, 10, 12) });
await simulation.take({ partition: ["laptop", "host"] });
await simulation.take({ wait: 60_000 });

// image it, then start another world where it ended
const image = await simulation.image("/tmp/world");
await using later = Simulation.restore(image, "later", options);
```

### Take a browser lock

`BrowserEnvironment` adds Web Locks, `BroadcastChannel`, storage, navigation and display.

```ts
import type { BrowserEnvironment } from "@destack/environment/browser";

/** Sync a space in one tab at a time. */
export async function syncOnce(environment: BrowserEnvironment, sync: () => Promise<void>) {
    await environment.locks.request("space", {}, sync);
}
```

## Comparison

### FoundationDB simulation

Simulation follows FoundationDB's: every node in one process, on a seeded clock and a faulty network.
Production code takes the same `Environment`, and a run is replayable data.

| FoundationDB                | `@destack/environment`                  | Difference                                                   |
| --------------------------- | --------------------------------------- | ------------------------------------------------------------ |
| `g_network`, `INetwork`     | `Environment`                           | Passed to code instead of a global.                          |
| simulated processes         | `simulation.environment(node)`          | The same.                                                    |
| buggify and fault injection | `degrade`, `partition`, `crash`, `bump` | Steps a scenario takes, chosen by the test.                  |
| a seed                      | `seed`, `SimulationImage`               | A world restores another's image, its seed split by a label. |

### Deno

Host effects follow Deno's APIs, taken as an object instead of the `Deno` global.

| Deno                   | `@destack/environment`         | Difference                                                |
| ---------------------- | ------------------------------ | --------------------------------------------------------- |
| `Deno.readTextFile`, … | `files.readTextFile`, …        | The same, plus `lock` and `tryLock`.                      |
| `Deno.Command`         | `process.spawn`, `process.run` | Takes the command as one array.                           |
| `Deno.serve`           | `server.http`                  | Takes a handler and WebSocket upgrades as in `Bun.serve`. |
| `--allow-read`, …      | `Environment<"files">`         | Asked for in the type, not at run time.                   |
