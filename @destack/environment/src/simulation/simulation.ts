import { Crypto } from "../crypto/crypto.ts";
import { SimulatedCrypto } from "../crypto/simulated.ts";
import { Environment, type HostCapability } from "../environment/environment.ts";
import type { Host } from "../host/host.ts";
import { SimulatedOpener } from "../opener/opener.ts";
import { SimulatedWorkerHost } from "../worker/simulated.ts";
import { MemoryFileSystem } from "../file/memory.ts";
import { SimulatedTelemetry } from "../telemetry/simulated.ts";
import { STATE_ATTRIBUTE } from "../telemetry/state.ts";
import { type ProcessOptions, SimulatedProcess } from "../process/simulated.ts";
import { SimulatedClock } from "../clock/simulated.ts";
import { type LogRecord, ROOT_CONTEXT, SeverityNumber, trace } from "@opentelemetry/api";
import { SIMULATION_SCOPE, SITES_VARIABLE, SimulatedScheduler } from "../scheduler/simulated.ts";
import { SimulatedNetwork } from "../network/simulated.ts";
import type { SimulationBridge, SimulationFiles, SimulationRuntime } from "./runtime.ts";
import { InstrumentedProcess } from "../process/instrumented.ts";
import type { Process } from "../process/process.ts";
import { SimulatedRandom } from "../random/simulated.ts";
import { Random } from "../random/random.ts";
import type { SimulationStep } from "./step.ts";
import { LineExporter } from "../telemetry/line.ts";
import type { SimulationImage } from "./image.ts";
import type { JsonValue } from "@destack/schema";
import { Clock } from "../clock/clock.ts";
import { abortTrace } from "../clock/trace.ts";
import { yieldToEventLoop } from "../clock/wait.ts";

/** The node a bridged host process's requests come from. */
const BRIDGE_NODE = "host";

/** The turns world work may spin between completions: at about 1 µs a turn, 200 ms. */
const LIVELOCK_TURNS = 200_000;

/** The real time a short operation may stall in flight before a run fails, ten seconds. */
const STALL_TIMEOUT = 10_000;

/** The real time long work may stall before a run fails: past a build, inside a scenario's 60 s. */
const LONG_STALL_TIMEOUT = 50_000;

/** The turns a livelock's report records the call sites of. */
const RECORDED_TURNS = 100;

/** The call sites a livelock's report names, most frequent first. */
const RECORDED_SITES = 5;

/** The machine every node runs on unless the simulation gives another, its home aside. */
const HOST: Omit<Host, "home"> = {
    os: "linux",
    architecture: "x64",
    version: "6.8.0",
    hostname: "simulation",
    processor: "simulation",
    processors: 1,
    memory: 2 ** 30,
    load: () => [0, 0, 0],
};

/** The variable that runs every world with jitter, exposing unscheduled real work, when `1`. */
const JITTER_VARIABLE = "DESTACK_SIMULATION_JITTER";

/** The variable that streams each world's logs and events and prints its span tree, when `tree`. */
const TELEMETRY_VARIABLE = "DESTACK_TELEMETRY";

/** The marker a world's root takes in its fingerprint, the same in every play. */
const ROOT = "<root>";

/** The random bytes of a simulation root's name: 64 bits, distinct across any run's simulations. */
const ROOT_BYTES = 8;

/** The FNV-1a 32-bit offset basis and prime, hashing a simulation's events. */
const FNV = { basis: 0x811c9dc5, prime: 0x01000193 } as const;

/** Parts per million, the unit clock drift is given in. */
const PARTS_PER_MILLION = 1_000_000;

/** The label splitting the telemetry's identifiers from the world's seed. */
const TELEMETRY_LABEL = "telemetry";

/** The locale every node of a simulation formats in unless it gives another. */
const LOCALE = "en-US";

/** The time zone every node of a simulation formats in unless it gives another. */
const TIME_ZONE = "UTC";

/** Something that happened in a simulation, in the order it happened. */
export type SimulationEvent =
    | {
          /** The clock moving to the next timer, or jumping. */
          readonly kind: "timer" | "jump";
          /** When, in the simulation's UTC epoch milliseconds. */
          readonly at: number;
      }
    | {
          /** A request or connection arriving, or lost on its way. */
          readonly kind: "request" | "loss";
          /** When, in the simulation's UTC epoch milliseconds. */
          readonly at: number;
          /** The sending node. */
          readonly from: string;
          /** What the node reached for: a request's method and URL, or a socket's address. */
          readonly target: string;
      }
    | {
          /** A request or connection refused. */
          readonly kind: "refusal";
          /** When, in the simulation's UTC epoch milliseconds. */
          readonly at: number;
          /** The sending node. */
          readonly from: string;
          /** What the node reached for: a request's method and URL, or a socket's address. */
          readonly target: string;
          /** Why: nothing serves the target, or a partition cuts the node off from it. */
          readonly reason: "unserved" | "partitioned";
      }
    | {
          /** A connection breaking at both ends. */
          readonly kind: "break";
          /** When, in the simulation's UTC epoch milliseconds. */
          readonly at: number;
          /** The connecting node. */
          readonly client: string;
          /** The accepting node. */
          readonly server: string;
      }
    | {
          /** The network cut or joined between nodes. */
          readonly kind: "partition" | "heal";
          /** When, in the simulation's UTC epoch milliseconds. */
          readonly at: number;
          /** A pair, one node against every other, or none for every pair. */
          readonly nodes: readonly string[];
      }
    | {
          /** A node starting its work, or crashing. */
          readonly kind: "start" | "crash";
          /** When, in the simulation's UTC epoch milliseconds. */
          readonly at: number;
          /** The node. */
          readonly node: string;
      }
    | {
          /** The faults every delivery meets changing. */
          readonly kind: "degrade";
          /** When, in the simulation's UTC epoch milliseconds. */
          readonly at: number;
          /** The share of deliveries lost, from 0 to 1. */
          readonly drop: number;
          /** The least milliseconds a delivery takes. */
          readonly least: number;
          /** The most milliseconds a delivery takes. */
          readonly most: number;
      }
    | {
          /** A node's clock jumping by some milliseconds, as a clock fault moves it. */
          readonly kind: "bump";
          /** When, in the simulation's UTC epoch milliseconds. */
          readonly at: number;
          /** The node. */
          readonly node: string;
          /** The milliseconds the node's clock moved, back when negative. */
          readonly by: number;
      }
    | {
          /** A settled operation completed: short ones per turn, the others at idle. */
          readonly kind: "completion";
          /** When, in the simulation's UTC epoch milliseconds. */
          readonly at: number;
          /** The order the operation began in among the short or the long ones. */
          readonly order: number;
          /** Its queue: short as a file read, long as a compile, unordered as a lock. */
          readonly queue: "short" | "long" | "unordered";
          /** The words the world's randomness drew before the operation completed. */
          readonly draws: number;
      };

/** Start a node's work in its environment, stopping it once the signal aborts. */
export type NodeStart<Running> = (
    environment: Environment<HostCapability>,
    signal: AbortSignal,
) => Promise<Running>;

/** A participant of a simulation, such as a machine or a tab, running work until a crash. */
export class SimulatedNode {
    /** The node's name, which partitions and the trace use. */
    readonly name: string;
    /** The node's environment: the world's clock and randomness, its files and its process. */
    readonly environment: Environment<HostCapability>;
    /** The simulation the node runs in. */
    readonly #simulation: Simulation;
    /** Make the node a fresh process, as each start after a crash has. */
    readonly #spawn: () => SimulatedProcess;
    /** Release what the world gives the node once it crashes. */
    readonly #release: () => void;
    /** The node's current simulated process. */
    #simulated: SimulatedProcess;
    /** The node's current process, instrumented. */
    #process: Process;
    /** The signal stopping the running work, absent while the node runs none. */
    #stop: AbortController | undefined;

    /** Make a node of a simulation from its effects, with a fresh process per start. */
    constructor(
        name: string,
        simulation: Simulation,
        effects: Omit<Environment<HostCapability>, "process">,
        spawn: () => SimulatedProcess,
        release: () => void,
    ) {
        // store the node's effects, its process read through the current one
        this.name = name;
        this.#simulation = simulation;
        this.#spawn = spawn;
        this.#release = release;
        this.#simulated = spawn();
        this.#process = new InstrumentedProcess(this.#simulated, effects.telemetry);
        const read = () => this.#process;
        this.environment = {
            ...effects,
            get process() {
                return read();
            },
        };
    }

    /** Start work on the node, or start it again after a crash, answering what the work answers. */
    async start<Running>(work: NodeStart<Running>): Promise<Running> {
        // refuse a node already running work
        if (this.#stop !== undefined) {
            throw new Error(`node '${this.name}' is already running`);
        }

        // start the work under a signal a crash aborts
        const stop = new AbortController();
        this.#stop = stop;
        this.#simulation.record({
            kind: "start",
            at: this.#simulation.clock.now(),
            node: this.name,
        });

        return await work(this.environment, stop.signal);
    }

    /** Stop the node at once, as a lost process, leaving only what it stored. */
    crash(): void {
        // stop the node's work, give it a fresh process, and release its sockets and listeners
        this.#simulation.record({
            kind: "crash",
            at: this.#simulation.clock.now(),
            node: this.name,
        });
        this.#stop?.abort(new Error(`node '${this.name}' crashed`));
        this.#simulated.release();
        this.#stop = undefined;
        this.#simulated = this.#spawn();
        this.#process = new InstrumentedProcess(this.#simulated, this.environment.telemetry);
        this.#release();
    }

    /** End the node with its world, killing the children its process started. */
    end(): void {
        this.#simulated.release();
    }
}

/** How a simulation's nodes run, beside its seed and start. */
export interface SimulationOptions {
    /** The process each node runs as, the host's by default. */
    readonly process?: ProcessOptions;
    /** The machine each node runs on, simulated where left out. */
    readonly host?: Partial<Host>;
    /** The locale each node formats in. */
    readonly locale?: string;
    /** The time zone each node formats in. */
    readonly timeZone?: string;
    /** The real milliseconds short work may stall in flight before a run fails. */
    readonly stallTimeout?: number;
    /** The real milliseconds long work may run without progress before a run fails. */
    readonly longStallTimeout?: number;
    /** The turns world work may spin between completions before it fails as busy. */
    readonly livelockTurns?: number;
    /** The runtime the simulation runs on, such as Bun or a page. */
    readonly runtime: SimulationRuntime;
    /** Whether real work settles after a seeded random real delay, exposing untracked real work. */
    readonly isJittered?: boolean;
    /** Whether each work records where it began, which the world's failures list. */
    readonly isRecordingSites?: boolean;
    /** The exporter writing the world's log records as lines while it runs, none when absent. */
    readonly logs?: LineExporter;
    /** Report the world's telemetry as it ends, such as its span tree or an export. */
    readonly report?: (telemetry: SimulatedTelemetry) => Promise<void>;
    /** Whether the world's telemetry records its events and tracked work, off by default. */
    readonly isTracing?: boolean;
    /** The most each node's clock is off the world's and drifts from it, none by default. */
    readonly skew?: Skew;
    /** Where the nodes' files live: on the host under the world's root, or in memory. */
    readonly files?: "host" | "memory";
    /** Whether host processes reach the world's network through a proxy, off by default. */
    readonly isBridged?: boolean;
}

/** The options of simulations. */
export const SimulationOptions = {
    /** Read the options a run gives every world from its process's variables, on a runtime. */
    of(
        process: Pick<Process, "variables"> & Partial<Pick<Process, "stderr">>,
        runtime: SimulationRuntime,
    ): Pick<
        SimulationOptions,
        "runtime" | "isJittered" | "isRecordingSites" | "isTracing" | "logs" | "report"
    > {
        // stream the world's logs and events, and write its span tree, when the run reads it back as a tree
        const { variables, stderr } = process;
        const tree = variables[TELEMETRY_VARIABLE] === "tree" ? stderr : undefined;
        const base = {
            runtime,
            isJittered: variables[JITTER_VARIABLE] === "1",
            isRecordingSites: variables[SITES_VARIABLE] === "1",
        };
        if (tree === undefined) {
            return base;
        }

        return {
            ...base,
            isTracing: true,
            logs: new LineExporter((line) => tree.writeSync(line), LineExporter.options(variables)),
            report: async (telemetry) => {
                tree.writeSync(`${await telemetry.describe()}\n`);
            },
        };
    },
};

/** How far nodes' clocks stray from the world's: each node draws its offset and drift within. */
export interface Skew {
    /** The most milliseconds a node's clock is ahead of or behind the world's. */
    readonly offset: number;
    /** The most parts per million a node's clock runs fast or slow. */
    readonly drift: number;
}

/** A simulated world of simulated time, seeded randomness, a faulty network and nodes. */
export class Simulation {
    /** The seed, which reproduces the simulation. */
    readonly seed: number;
    /** The simulated time. */
    readonly clock: SimulatedClock;
    /** The scheduler the world's work runs under, its operations completed in order. */
    readonly scheduler: SimulatedScheduler;
    /** The seeded randomness. */
    readonly random: SimulatedRandom;
    /** The crypto every node shares, so a key one node made signs on another. */
    readonly #crypto: Crypto;
    /** The network between the nodes. */
    readonly network: SimulatedNetwork;
    /** The worker threads, each a node running the body defined for its module. */
    readonly workers: SimulatedWorkerHost;
    /** The nodes' openers, recording the URLs each opened. */
    readonly opener: SimulatedOpener;
    /** The directory of the nodes' files, on the host and removed on dispose, or in memory. */
    readonly root: string;
    /** The files every node shares in a memory world, absent when they live on the host. */
    readonly #memory: MemoryFileSystem | undefined;
    /** Each skewed node's view of the world's clock, which a bump moves. */
    readonly #views = new Map<string, ReturnType<SimulatedClock["view"]>>();
    /** Each node's files, whose locks its crash releases. */
    readonly #files = new Map<string, SimulationFiles>();
    /** The lock releases crashed nodes started, which disposal waits for. */
    readonly #releases: Promise<void>[] = [];
    /** The telemetry every node emits, recorded in memory. */
    readonly telemetry: SimulatedTelemetry;
    /** How the nodes run, as given, which a fork runs with too. */
    readonly #options: SimulationOptions;
    /** The process each node runs as, the host's in the world's root unless given. */
    readonly #process: ProcessOptions;
    /** The machine each node runs on, with its home in the world's root unless given. */
    readonly #host: Host;
    /** Whether this process removed ended processes' roots, which it does once. */
    /** The nodes, by name. */
    readonly #nodes = new Map<string, SimulatedNode>();
    /** How each mount writes its durable state into an image, by its name. */
    readonly #mounts = new Map<string, (directory: string) => Promise<JsonValue>>();
    /** What each mount wrote into the image the world started from, none in a fresh world. */
    #restored: Readonly<Record<string, JsonValue>> = {};
    /** The listeners of node crashes. */
    readonly #crashListeners = new Set<(node: string) => void>();
    /** Move the world's clock, which its loop alone does. */
    readonly #setTime: (time: number) => void;
    /** The loop moving the world's time, running from construction until disposed. */
    readonly #moving: Promise<void>;
    /** Whether the world runs, false once disposed. */
    #isRunning = true;
    /** The waits for the world to go idle, answered at the loop's next idle point. */
    readonly #idlers: PromiseWithResolvers<void>[] = [];
    /** The jump the loop takes at its next idle point, absent with none asked. */
    #jump: { readonly to: number; readonly answer: PromiseWithResolvers<void> } | undefined;
    /** The wake of the loop waiting for new work, absent while it works. */
    #wake: (() => void) | undefined;
    /** The waits for the next idle point after time moves, each with the moves at its start. */
    #steps: { readonly answer: PromiseWithResolvers<void>; readonly moves: number }[] = [];
    /** The times the loop moved the world's time, to a timer or by a jump. */
    #moves = 0;
    /** The driver's waits moving the world's time, each where it began. */
    readonly #waits = new Set<Error>();
    /** The failure of the loop, refusing later waits, thrown at dispose unless a wait took it. */
    #failure: { readonly error: unknown; readonly isTaken: boolean } | undefined;
    /** The proxy host processes reach the world's network through, absent unless bridged. */
    readonly #bridge: SimulationBridge | undefined;
    /** The world's disposal, absent until it began. */
    #disposed: Promise<void> | undefined;
    /** The events that happened, traced or not, which the loop reads as progress. */
    #events = 0;
    /** The FNV-1a hash of every event so far, equal across runs of one seed and work. */
    #fingerprint = FNV.basis;

    /** Start a simulation at a time from a seed. */
    constructor(options: SimulationOptions & { readonly seed: number; readonly start: number }) {
        // create the clock, randomness, crypto and network
        this.seed = options.seed;
        const owned = SimulatedClock.owned(options.start);
        this.clock = owned.clock;
        this.#setTime = owned.move;
        this.random = new SimulatedRandom(options.seed);
        this.#crypto = new SimulatedCrypto(options.runtime.crypto, this.random);
        // draw the telemetry's identifiers from a split seed, so tracing never shifts the world's draws
        const identifiers = new SimulatedRandom(
            SimulatedRandom.split(options.seed, TELEMETRY_LABEL),
        );
        // stream the world's log records as lines when the run asks for them
        const processors = options.logs === undefined ? [] : [options.logs.processor];
        this.telemetry = new SimulatedTelemetry({
            clock: this.clock,
            random: identifiers,
            processors,
        });
        this.#options = options;
        this.scheduler = new SimulatedScheduler({
            isOrdered: true,
            world: this,
            ...(options.isJittered === true ? { jitter: options.seed } : {}),
            isRecordingSites: options.isRecordingSites === true,
            ...(options.isTracing === true ? { telemetry: this.telemetry } : {}),
        });
        const { runtime } = options;
        this.network = new SimulatedNetwork(
            this.clock,
            this.scheduler,
            this.random,
            runtime,
            (event) => this.record(event),
        );
        this.opener = new SimulatedOpener();
        this.workers = new SimulatedWorkerHost({
            scheduler: this.scheduler,
            start: (node, body) => void this.node(node).start(body),
            crash: (node) => this.node(node).crash(),
        });

        // give the nodes their process, machine and a root for their files
        const name = crypto.getRandomValues(new Uint8Array(ROOT_BYTES)).toHex();
        const { root, home } = runtime.open(name);
        this.root = root;
        this.#memory =
            options.files === "memory"
                ? MemoryFileSystem.create({
                      clock: this.clock,
                      random: this.random,
                      workingDirectory: this.root,
                      directories: [home],
                  })
                : undefined;

        // bridge host processes into the world's network when asked
        this.#bridge =
            options.isBridged === true
                ? runtime.bridge(this.root, (request) =>
                      this.environment(BRIDGE_NODE).network.fetch(request),
                  )
                : undefined;
        const process = options.process ?? runtime.process(this.root, home);
        this.#process = {
            ...process,
            variables: { ...process.variables, ...this.#bridge?.variables },
        };
        this.#host = { ...HOST, home, ...options.host };

        // run the world
        this.#moving = this.#move();
    }

    /** Start a world from an image at its time, its seed split by a label, its mounts restored. */
    static restore(image: SimulationImage, label: string, options: SimulationOptions): Simulation {
        const restored = new Simulation({
            ...options,
            seed: SimulatedRandom.split(image.seed, label),
            start: image.time,
        });
        restored.#restored = image.mounts;

        return restored;
    }

    /** Mount durable state by a name: how it writes itself below a directory into its record. */
    mount(name: string, write: (directory: string) => Promise<JsonValue>): void {
        if (this.#mounts.has(name)) {
            throw new TypeError(`the world already mounts '${name}'`);
        }
        this.#mounts.set(name, write);
    }

    /** Read a mount's record from the image the world started from, absent in a fresh world. */
    restored(name: string): JsonValue | undefined {
        return this.#restored[name];
    }

    /** Image the world at its time: each mount written below the directory, by its name. */
    async image(directory: string): Promise<SimulationImage> {
        // NOTE #Robustness: mounts record absolute paths below the directory, so images do not relocate
        const time = this.clock.now();
        const written = await Promise.all(
            [...this.#mounts].map(
                async ([name, write]) => [name, await write(`${directory}/${name}`)] as const,
            ),
        );

        return { seed: this.seed, time, mounts: Object.fromEntries(written) };
    }

    /** Stop the world's loop, remove the nodes' files, and stop the telemetry's context, once. */
    [Symbol.asyncDispose](): Promise<void> {
        this.#disposed ??= this.#dispose();

        return this.#disposed;
    }

    /** Release the nodes' locks, stop the world's loop, remove its files and stop its telemetry. */
    async #dispose(): Promise<void> {
        // record the waits and work it stops mid-way, which a test that timed out abandoned
        if (this.#waits.size > 0 || this.scheduler.inFlight > 0) {
            this.#logInFlight("abandoned", SeverityNumber.INFO, {
                attributes: { [STATE_ATTRIBUTE]: "world" },
            });
        }

        // end each node, so no child a test left outlives its world or waits on it
        for (const node of this.#nodes.values()) {
            node.end();
        }

        // warn when a step stalls
        let step = "report";
        const disposing = new AbortController();
        this.#warnStalled(disposing.signal, () => `the disposal stalls at its ${step}`);

        // report what the world spent and stop the loop, then remove the files however it stopped
        try {
            await this.#options.report?.(this.telemetry);

            // finish the crashes' lock releases, then release each node's locks
            step = "lock release";
            await Promise.all(this.#releases);
            await Promise.all([...this.#files.values()].map((files) => files.release()));

            // stop the loop and detach the world's clock, scheduler and telemetry
            step = "loop stop";
            this.#isRunning = false;
            this.#wake?.();
            await this.#moving;
            this.clock.detach();
            this.scheduler.detach();
            this.telemetry.context.disable();
            this.#bridge?.close();
        } finally {
            step = "file removal";
            try {
                await this.#options.runtime.remove(this.root);
            } finally {
                disposing.abort();
            }
        }

        // refuse a failure no wait took
        if (this.#failure !== undefined && !this.#failure.isTaken) {
            throw this.#failure.error;
        }
    }

    /** Count an event as progress, fold a world event into the fingerprint, and trace it. */
    record(event: SimulationEvent): void {
        // count the event
        this.#events += 1;

        // fold world events into the fingerprint, the root as a marker
        if (event.kind !== "completion") {
            const encoded = JSON.stringify(event).replaceAll(this.root, ROOT);
            let hash = this.#fingerprint;
            for (let index = 0; index < encoded.length; index += 1) {
                hash = Math.imul(hash ^ encoded.charCodeAt(index), FNV.prime) >>> 0;
            }
            this.#fingerprint = hash;
        }

        // emit it into the world's telemetry at its time while tracing, as a debug record
        if (this.#options.isTracing === true) {
            const { kind, at, ...fields } = event;
            this.telemetry.loggers.getLogger(SIMULATION_SCOPE).emit({
                eventName: `${SIMULATION_SCOPE}.${kind}`,
                severityNumber: SeverityNumber.DEBUG,
                timestamp: at,
                observedTimestamp: at,
                attributes: Object.fromEntries(
                    Object.entries(fields).map(([name, value]) => [
                        `${SIMULATION_SCOPE}.${name}`,
                        value,
                    ]),
                ),
            });
        }
    }

    /** The hash of the world's events so far, equal across plays of one seed. */
    get fingerprint(): number {
        return this.#fingerprint;
    }

    /** Read a node's environment: the world's clock and randomness, and its own effects. */
    environment(node: string): Environment<HostCapability> {
        return this.node(node).environment;
    }

    /** Read a node by its name, made on its first read with its effects on the world's clock. */
    node(name: string): SimulatedNode {
        // reuse the node
        const known = this.#nodes.get(name);
        if (known !== undefined) {
            return known;
        }

        // give the node its effects, a fresh process per start, and its release on a crash
        const { scheduler, random } = this;
        const effects = {
            clock: this.#clockOf(name),
            scheduler,
            random,
            crypto: Crypto.run(this.#crypto, scheduler),
            network: this.network.of(name),
            compression: this.#options.runtime.compression,
            telemetry: this.telemetry.host(name),
            locale: this.#options.locale ?? LOCALE,
            timeZone: this.#options.timeZone ?? TIME_ZONE,
            build: null,
            workers: this.workers.of(name),
            server: this.network.server(name),
            files: this.#filesOf(name),
            host: this.#host,
            opener: this.opener.of(name),
        };
        const spawn = () =>
            new SimulatedProcess(
                this.#process,
                { scheduler, clock: effects.clock },
                this.#options.runtime,
            );
        const instrumented = Environment.instrument(effects, effects.telemetry);
        const node = new SimulatedNode(name, this, instrumented, spawn, () => this.#release(name));
        this.#nodes.set(name, node);

        return node;
    }

    /** Take one of its own steps, then wait for the world's next idle point. */
    async take(step: SimulationStep): Promise<void> {
        // wait on time, or move the clock at once
        const { network } = this;
        if ("wait" in step) {
            await this.run(this.clock.now() + step.wait);
        } else if ("jump" in step) {
            await this.jump(this.clock.now() + step.jump);
        }
        // cut, join or isolate nodes
        else if ("partition" in step) {
            network.partition(...step.partition);
        } else if ("heal" in step) {
            network.heal(...step.heal);
        } else if ("isolate" in step) {
            network.isolate(step.isolate);
        } else if ("rejoin" in step) {
            network.rejoin(step.rejoin);
        }
        // crash a node, degrade the network, or bump a node's clock
        else if ("crash" in step) {
            this.node(step.crash).crash();
        } else if ("degrade" in step) {
            network.degrade(step.degrade);
        } else {
            this.bump(step.bump.node, step.bump.milliseconds);
        }

        await this.idle();
    }

    /** Jump a node's clock by some milliseconds in a clock fault, back when negative. */
    bump(node: string, by: number): void {
        // refuse an unknown node, and one reading the world's clock
        const view = this.#views.get(node);
        if (!this.#nodes.has(node)) {
            throw new TypeError(`the world has no node '${node}'`);
        } else if (view === undefined) {
            throw new TypeError(`node '${node}' reads the world's clock: give the world a skew`);
        }

        // move it, recording the bump
        view.bump(by);
        this.record({ kind: "bump", at: this.clock.now(), node, by });
    }

    /** Make a node's files: a view of the world's memory, or the host's below its root. */
    #filesOf(node: string): SimulationFiles {
        const files =
            this.#memory?.view() ??
            this.#options.runtime.files(this.root, this.scheduler, this.random);
        this.#files.set(node, files);

        return files;
    }

    /** Make a node's clock: the world's, or a view of it drawn from the seed within the skew. */
    #clockOf(node: string): Clock {
        // read the world's clock without a skew
        const { skew } = this.#options;
        if (skew === undefined) {
            return this.clock;
        }

        // draw the node's offset and drift within the bounds
        const offset = (Random.fraction(this.random) * 2 - 1) * skew.offset;
        const drift = (Random.fraction(this.random) * 2 - 1) * skew.drift;

        // view the clock at that offset and rate
        const view = this.clock.view({
            offset: Math.round(offset),
            rate: 1 + drift / PARTS_PER_MILLION,
        });
        this.#views.set(node, view);

        return view;
    }

    /** Call a listener on each node crash until the subscription disposes. */
    onCrash(listener: (node: string) => void): Disposable {
        this.#crashListeners.add(listener);

        return { [Symbol.dispose]: () => this.#crashListeners.delete(listener) };
    }

    /** Release a crashed node's sockets and listeners, and tell the crash listeners. */
    #release(node: string): void {
        // release its sockets, listeners, locks and workers, then tell the listeners
        this.network.release(node);
        const files = this.#files.get(node);
        if (files !== undefined) {
            this.#releases.push(files.release());
        }
        this.workers.release(node);
        for (const listener of this.#crashListeners) {
            listener(node);
        }
    }

    /** Warn when the world stalls. */
    #warnStalled(signal: AbortSignal, stall: () => string): void {
        // record the stall
        const timer = setTimeout(() => {
            this.#logInFlight("stalled", SeverityNumber.WARN, { body: stall() });
        }, STALL_TIMEOUT);

        // clear it once work comes
        signal.addEventListener("abort", () => clearTimeout(timer), { once: true });
    }

    /** Log the unfinished work at warn: the pending work and the running spans. */
    logUnfinished(): void {
        this.#logInFlight("unfinished", SeverityNumber.WARN);
    }

    /** Log an event of the world, then one record per wait, work in flight and running span. */
    #logInFlight(
        event: string,
        severityNumber: SeverityNumber,
        record: Pick<LogRecord, "body" | "exception" | "attributes"> = {},
    ): void {
        // log the event with the counts of what is in flight
        const at = this.clock.now();
        const logger = this.telemetry.loggers.getLogger(SIMULATION_SCOPE);
        const waits = this.waiting();
        const pending = this.scheduler.pendingAttributes();
        const blocked = this.scheduler.blockedAttributes();
        const running = this.telemetry.running();
        logger.emit({
            ...record,
            eventName: `${SIMULATION_SCOPE}.${event}`,
            timestamp: at,
            observedTimestamp: at,
            severityNumber,
            attributes: {
                ...record.attributes,
                [`${SIMULATION_SCOPE}.pending.count`]: waits.length + pending.length,
                [`${SIMULATION_SCOPE}.running.count`]: running.length,
                [`${SIMULATION_SCOPE}.blocked.count`]: blocked.length,
            },
        });

        // log each wait on the world with where it began
        for (const site of waits) {
            logger.emit({
                eventName: `${SIMULATION_SCOPE}.wait.pending`,
                timestamp: at,
                observedTimestamp: at,
                severityNumber,
                attributes: { "code.stacktrace": site },
            });
        }

        // log each work in flight with what it is, whether it settled and where it began
        for (const attributes of pending) {
            logger.emit({
                eventName: `${SIMULATION_SCOPE}.work.pending`,
                timestamp: at,
                observedTimestamp: at,
                severityNumber,
                attributes,
            });
        }

        // log each blocked world work with what it waits for
        for (const attributes of blocked) {
            logger.emit({
                eventName: `${SIMULATION_SCOPE}.work.blocked`,
                timestamp: at,
                observedTimestamp: at,
                severityNumber,
                attributes,
            });
        }

        // log each running span in its own trace, with its attributes and its host time so far
        for (const { span, elapsed } of running) {
            logger.emit({
                eventName: `${SIMULATION_SCOPE}.span.running`,
                timestamp: at,
                observedTimestamp: at,
                severityNumber,
                context: trace.setSpan(ROOT_CONTEXT, span),
                attributes: {
                    ...span.attributes,
                    [`${SIMULATION_SCOPE}.span.name`]: span.name,
                    duration_ms: elapsed,
                },
            });
        }
    }

    /** Wait for the world's next idle point: nothing left to do before its next timer. */
    idle(): Promise<void> {
        // refuse a wait on a failed world
        if (this.#failure !== undefined) {
            return Promise.reject(this.#failure.error);
        }

        // wait for the loop's next idle point
        const answer = Promise.withResolvers<void>();
        this.#idlers.push(answer);
        this.#wake?.();

        return answer.promise;
    }

    /** Wait for idle points until a condition holds, refusing it past a timeout in milliseconds. */
    async until(condition: () => boolean | Promise<boolean>, timeout?: number): Promise<void> {
        // record where the wait begins
        const close = abortTrace.open(abortTrace.begin());

        // stop the world's time at the timeout, withdrawing it once the wait ends
        const withdrawn = new AbortController();
        let isLate = false;
        if (timeout !== undefined) {
            void this.clock.sleep(timeout, withdrawn.signal).then(
                () => (isLate = true),
                () => undefined,
            );
        }
        try {
            // check after the work due now, then after each move of time
            let isSettled = false;
            while (!(await condition())) {
                // refuse a condition the timeout passed
                if (isLate) {
                    throw new Error("the world reached its timeout before its condition was met");
                }
                await (isSettled ? this.#step() : this.idle());
                isSettled = true;
            }
        } finally {
            close();
            withdrawn.abort();
        }
    }

    /** Run the world on time to a later time, each timer firing at its time, until idle. */
    async run(to: number): Promise<void> {
        await this.wait(this.clock.sleep(to - this.clock.now()));
        await this.idle();
    }

    /** Sleep the driver on the world's time, moving it as far, until idle. */
    async sleep(milliseconds: number): Promise<void> {
        await this.run(this.clock.now() + milliseconds);
    }

    /** Wait for a world's result, moving its time while the result waits on it. */
    async wait<Value>(result: PromiseLike<Value>): Promise<Value> {
        // record where the wait begins
        const close = abortTrace.open(abortTrace.begin());

        // move time until the result settles
        const began = new Error("a wait on the world");
        this.#waits.add(began);
        this.#wake?.();
        try {
            return await result;
        } finally {
            close();
            this.#waits.delete(began);
        }
    }

    /** List the driver's waits moving the world's time now, each with where it began. */
    waiting(): string[] {
        return [...this.#waits].map((began) =>
            (began.stack ?? "").split("\n").slice(2, 8).join(" < "),
        );
    }

    /** Jump to a later time at once, waking each due timer once, until the world is idle. */
    jump(to: number): Promise<void> {
        // refuse a jump on a failed world, and a second one at once
        if (this.#failure !== undefined) {
            return Promise.reject(this.#failure.error);
        }
        if (this.#jump !== undefined) {
            return Promise.reject(new Error("a simulation cannot jump while it jumps"));
        }

        // let the loop jump at its next idle point
        const answer = Promise.withResolvers<void>();
        this.#jump = { to, answer };
        this.#wake?.();

        return answer.promise;
    }

    /** Wait for the world's next idle point after its time moves, refused once nothing is left. */
    #step(): Promise<void> {
        // refuse a wait on a failed world
        if (this.#failure !== undefined) {
            return Promise.reject(this.#failure.error);
        }

        // wait for the loop's next idle point after a move
        const answer = Promise.withResolvers<void>();
        this.#steps.push({ answer, moves: this.#moves });
        this.#wake?.();

        return answer.promise;
    }

    /** Move the world's time to each next timer once idle, until disposed. */
    async #move(): Promise<void> {
        try {
            while (this.#isRunning) {
                // run the work at the current time until idle
                await this.#runUntilIdle();
                this.#requireRunning();
                const { next } = this.clock;
                const now = this.clock.now();
                const jump = this.#jump;

                // fire the timers due now
                if (next !== undefined && next <= now) {
                    this.#setTime(now);
                }
                // answer the waits for an idle world, then run the work they start
                else if (this.#idlers.length > 0) {
                    for (const idler of this.#idlers.splice(0)) {
                        idler.resolve();
                    }
                }
                // answer the steps begun before the last move, then run the work they start
                else if (this.#steps.some((step) => step.moves < this.#moves)) {
                    const moved = this.#steps.filter((step) => step.moves < this.#moves);
                    this.#steps = this.#steps.filter((step) => step.moves === this.#moves);
                    for (const step of moved) {
                        step.answer.resolve();
                    }
                }
                // jump when asked, answering the jump once the woken work is idle
                else if (jump !== undefined) {
                    this.#jump = undefined;
                    this.record({ kind: "jump", at: jump.to });
                    this.#setTime(Math.max(now, jump.to));
                    this.#moves += 1;
                    this.#idlers.push(jump.answer);
                }
                // move time to the next timer while the driver waits on it
                else if (next !== undefined && (this.#waits.size > 0 || this.#steps.length > 0)) {
                    this.record({ kind: "timer", at: next });
                    this.#setTime(next);
                    this.#moves += 1;
                }
                // refuse the steps of a world with nothing left to do
                else if (this.#steps.length > 0) {
                    const error = new Error("the world went idle with nothing left to do");
                    for (const step of this.#steps.splice(0)) {
                        step.answer.reject(error);
                    }
                }
                // wait for new work unless disposed, warning of a stall while a timer is due
                else if (this.#isRunning) {
                    const woken = new Promise<void>((resolve) => {
                        this.#wake = resolve;
                    });
                    const waited = new AbortController();
                    if (next !== undefined) {
                        this.#warnStalled(
                            waited.signal,
                            () => "a timer is due and nothing moves time to it",
                        );
                    }
                    await Promise.race([
                        woken,
                        this.clock.nextActivity(),
                        this.scheduler.nextActivity(),
                    ]);
                    waited.abort();
                    this.#wake = undefined;
                }
            }
        } catch (error) {
            // record the failure with the work in flight into the world's telemetry
            this.#logInFlight("failure", SeverityNumber.ERROR, { exception: error });

            // fail the clock's waits, the idle waits and the jump with the loop, keeping the failure
            const failed = this.clock.fail(error) + this.scheduler.fail(error);
            const idlers = [
                ...this.#idlers.splice(0),
                ...this.#steps.splice(0).map((step) => step.answer),
            ];
            for (const idler of idlers) {
                idler.reject(error);
            }
            this.#jump?.answer.reject(error);
            const isTaken = failed > 0 || idlers.length > 0 || this.#jump !== undefined;
            this.#jump = undefined;
            this.#failure = { error, isTaken };
        }
    }

    /** Run pending work until a macrotask turn passes without progress or real work in flight. */
    async #runUntilIdle(): Promise<void> {
        // start from the current progress, nothing counted as busy
        let progress = this.#progress();
        let busy = 0;
        let isMoving = true;
        let movedAt = Clock.system.now();
        const stallTimeout = this.#options.stallTimeout ?? STALL_TIMEOUT;
        const longStallTimeout = this.#options.longStallTimeout ?? LONG_STALL_TIMEOUT;
        const livelockTurns = this.#options.livelockTurns ?? LIVELOCK_TURNS;

        // arm one watchdog at the shorter limit for the waits on real work, re-armed once it fires
        const watchdog = new AbortController();
        let isStallDue = false;
        const arm = () =>
            Clock.system.sleep(Math.min(stallTimeout, longStallTimeout), watchdog.signal).then(
                () => {
                    isStallDue = true;
                },
                () => undefined,
            );
        let stall = arm();
        try {
            for (;;) {
                // yield one turn while work moves or no real work is in flight
                const { clock, scheduler } = this;
                if (isMoving || scheduler.real === 0) {
                    await yieldToEventLoop();
                }
                // complete the next short operation in begin order once settled, as the world stands still
                else if (scheduler.isNextShortSettled) {
                    const order = scheduler.completeShort();
                    const { draws } = this.random;
                    this.record({
                        kind: "completion",
                        at: clock.now(),
                        order,
                        queue: "short",
                        draws,
                    });
                    busy = 0;
                    await yieldToEventLoop();
                }
                // complete the next long operation in begin order once idle, else a settled unordered one
                else if (
                    (scheduler.isNextLongSettled || scheduler.isUnorderedSettled) &&
                    scheduler.isShortCompleted
                ) {
                    const queue = scheduler.isNextLongSettled ? "long" : "unordered";
                    const order =
                        queue === "long" ? scheduler.completeLong() : scheduler.completeUnordered();
                    const { draws } = this.random;
                    this.record({ kind: "completion", at: clock.now(), order, queue, draws });
                    busy = 0;
                    await yieldToEventLoop();
                }
                // wait for real work to begin or settle, or for the watchdog, re-arming it once it fired
                else {
                    await Promise.race([scheduler.nextActivity(), stall]);
                    if (isStallDue) {
                        isStallDue = false;
                        stall = arm();
                    }
                }

                // fail with a failure the world's work reported, then stop once a turn made no progress and no work is in flight
                this.#requireRunning();
                const next = this.#progress();
                if (next === progress && scheduler.inFlight === 0) {
                    return;
                }
                isMoving = next !== progress;
                progress = next;
                movedAt = isMoving ? Clock.system.now() : movedAt;

                // refuse a short operation stalled past its limit, and other real work past the far longer one, listing the work in flight
                const stalled = Clock.system.now() - movedAt;
                const isShortStalled = scheduler.running.short > 0 && stalled >= stallTimeout;
                const isLongStalled = scheduler.real > 0 && stalled >= longStallTimeout;
                if (isShortStalled || isLongStalled) {
                    // name the counts of the work in flight, then list it
                    const runningCount = scheduler.running.all;
                    const realCount = scheduler.real;
                    const shortCount = scheduler.running.short;
                    throw new Error(
                        `work stayed in flight for ${stalled} ms without settling, ${runningCount} of ${realCount} real work running (${shortCount} short):\n${this.scheduler
                            .pending()

                            .join("\n")}`,
                    );
                }

                // refuse world work waiting on a pending timer past the short limit, as untracked host work may settle
                const isWaitingOnTime =
                    scheduler.inFlight > 0 && scheduler.real === 0 && clock.next !== undefined;
                if (isWaitingOnTime && stalled >= stallTimeout) {
                    throw new Error(
                        `the world's work waits on simulated time, which cannot move while it is in flight:\n${this.scheduler
                            .pending()

                            .join("\n")}`,
                    );
                }

                // refuse the world's own work spinning between completions without moving time, listing its call sites
                busy += scheduler.real === 0 ? 1 : 0;
                if (busy >= livelockTurns) {
                    const pending = this.scheduler.pending();
                    const sites = [...(await this.#busy()), ...pending];
                    throw new Error(
                        `the simulation kept busy for ${busy} turns without moving time:\n${sites.join("\n")}`,
                    );
                }
            }
        } finally {
            watchdog.abort();
        }
    }

    /** Record what the next turns begin, by call site, most frequent first. */
    async #busy(): Promise<string[]> {
        // record a few turns of waits and tracked work
        const stops = [this.clock.record(), this.scheduler.record()];
        for (let turn = 0; turn < RECORDED_TURNS; turn += 1) {
            await yieldToEventLoop();
        }

        // count each call site
        const counts = new Map<string, number>();
        for (const site of stops.flatMap((stop) => stop())) {
            counts.set(site, (counts.get(site) ?? 0) + 1);
        }

        return [...counts]
            .toSorted(([, left], [, right]) => right - left)
            .slice(0, RECORDED_SITES)
            .map(([site, count]) => `${count}x ${site}`);
    }

    /** Refuse to go on once the world's work reported a failure. */
    #requireRunning(): void {
        const { failure } = this.scheduler;
        if (failure !== undefined) {
            throw failure.error;
        }
    }

    /** Read the simulation's progress: waits, settles, events and deliveries, each only growing. */
    #progress(): number {
        const { clock, scheduler, network } = this;

        return clock.begun + scheduler.settled + this.#events + network.sent + network.delivered;
    }
}
