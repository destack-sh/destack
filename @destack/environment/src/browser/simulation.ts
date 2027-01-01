import { Compression } from "../compression/compression.ts";
import { Crypto } from "../crypto/crypto.ts";
import type { Network } from "../network/network.ts";
import type { ProcessOptions } from "../process/simulated.ts";
import type { Server } from "../server/server.ts";
import type { SimulationRuntime } from "../simulation/runtime.ts";
import { BrowserEnvironment } from "./environment.ts";
import type { Display } from "./display/display.ts";
import { MemoryNavigation } from "./navigation/navigation.ts";
import type { Broadcast, BroadcastPort } from "./broadcast/broadcast.ts";
import type { HeldLock, LockMode, LockOptions, LockManager } from "./lock/lock.ts";
import {
    MemoryResponseCache,
    MemoryStorageArea,
    type ResponseCache,
    type Storage,
} from "./storage/storage.ts";
import type { Environment } from "../environment/environment.ts";
import type { SimulatedClock } from "../clock/simulated.ts";
import { abortable } from "../clock/wait.ts";
import type { SimulatedScheduler } from "../scheduler/simulated.ts";
import type { Simulation } from "../simulation/simulation.ts";
import type { BrowserCapability } from "./capability.ts";
import type { Push, PushPermission, PushSubscription } from "./push/push.ts";
import { ServiceWorkerContainer } from "./worker/worker.ts";

/** The URL every node's session history starts at unless the browser gives another. */
const URL_START = "https://app.test/";

/** The frames a simulated display shows each second. */
const FRAMES_PER_SECOND = 60;

/** The push service URL of a simulated browser. */
const PUSH_URL = "https://push.test/subscription";

/** The keys of a simulated browser, RFC 8291's example (section 5). */
const PUSH_KEYS = {
    p256dh: "BCVxsr7N_eNgVRqvHtD0zTZsEc6-VV-JvLexhqUzORcxaOzi6-AYWXvTBHm4bjyPjs7Vd8pZGH6SRpkNtoIAiw4",
    auth: "BTBZMqHH6r4Tts7J_aSIgg",
};

/** A node's storage, kept in memory. */
export class SimulatedStorage implements Storage {
    /** The origin's area. */
    readonly local = new MemoryStorageArea();
    /** The browser tab's own area. */
    readonly session = new MemoryStorageArea();
    /** The origin's caches of responses, by name. */
    readonly #caches = new Map<string, MemoryResponseCache>();
    /** The state of the persistent-storage permission, which a prompt leaves to the person. */
    readonly #permission: PermissionState;
    /** The person's answer to the persistence prompt, which a prompted request waits for. */
    readonly #answer = Promise.withResolvers<boolean>();
    /** Whether the browser keeps the storage under pressure. */
    isPersisted = false;

    /** Make a node's storage under a persistent-storage permission. */
    constructor(permission: PermissionState = "granted") {
        this.#permission = permission;
    }

    /** Open a cache of responses, the same one for a name. */
    async cache(name: string): Promise<ResponseCache> {
        const cache = this.#caches.get(name) ?? new MemoryResponseCache();
        this.#caches.set(name, cache);

        return cache;
    }

    /** List the names of the caches. */
    async cacheNames(): Promise<readonly string[]> {
        return [...this.#caches.keys()];
    }

    /** Delete a cache, answering whether there was one. */
    async deleteCache(name: string): Promise<boolean> {
        return this.#caches.delete(name);
    }

    /** Count the bytes of the caches. */
    async usage(): Promise<number> {
        return [...this.#caches.values()].reduce((total, { size }) => total + size, 0);
    }

    /** Persist the storage, at once or once the person answers the browser's prompt. */
    async persist(): Promise<boolean> {
        this.isPersisted =
            this.#permission === "prompt"
                ? await this.#answer.promise
                : this.#permission === "granted";

        return this.isPersisted;
    }

    /** Answer the browser's persistence prompt as the person does. */
    answer(isGranted: boolean): void {
        this.#answer.resolve(isGranted);
    }
}

/** A node's hold of a lock, or its request waiting for one. */
interface LockHold {
    /** The node that asked. */
    readonly node: string;
    /** How it holds the lock. */
    readonly mode: LockMode;
    /** Grant the waiting request the lock. */
    readonly grant: () => void;
    /** Fail the waiting request. */
    readonly reject: (reason: unknown) => void;
}

/** One origin's locks, shared by every node of a browser simulation, granted in request order. */
export class LockTable {
    /** The holders of each lock by name. */
    readonly #held = new Map<string, LockHold[]>();
    /** The waiting requests of each lock by name, oldest first. */
    readonly #waiting = new Map<string, LockHold[]>();

    /** Read a node's view of the locks, its holds released once it crashes. */
    of(node: string): LockManager {
        return {
            request: (name, options, callback) => this.#request(node, name, options, callback),
            query: async () => ({
                held: [...this.#held].flatMap(([name, holds]) =>
                    holds.map(({ mode }) => ({ name, mode })),
                ),
            }),
        };
    }

    /** Release a crashed node's holds, and fail its waiting requests. */
    release(node: string): void {
        for (const name of new Set([...this.#held.keys(), ...this.#waiting.keys()])) {
            // drop the node's holds and requests
            const held = this.#held.get(name) ?? [];
            const waiting = this.#waiting.get(name) ?? [];
            this.#held.set(
                name,
                held.filter((hold) => hold.node !== node),
            );
            this.#waiting.set(
                name,
                waiting.filter((hold) => hold.node !== node),
            );

            // fail the node's requests, and grant the requests its holds blocked
            for (const hold of waiting.filter((each) => each.node === node)) {
                hold.reject(new Error(`node '${node}' crashed`));
            }
            this.#grant(name);
        }
    }

    /** Take a named lock while a callback runs, answering the callback's result. */
    async #request<Value>(
        node: string,
        name: string,
        options: LockOptions,
        callback: (lock: HeldLock | null) => Promise<Value>,
    ): Promise<Value> {
        // refuse an aborted request, and run without the lock if asked and taken
        options.signal?.throwIfAborted();
        const mode = options.mode ?? "exclusive";
        const held = this.#held.get(name) ?? [];
        const waiting = this.#waiting.get(name) ?? [];
        const isFree = waiting.length === 0 && fits(held, mode);
        if (!isFree && options.ifAvailable === true) {
            return callback(null);
        }

        // join the line, leaving it once the signal aborts before the grant
        const { promise: granted, resolve, reject } = Promise.withResolvers<void>();
        const hold = { node, mode, grant: resolve, reject };
        const abort = () => {
            this.#waiting.set(
                name,
                (this.#waiting.get(name) ?? []).filter((each) => each !== hold),
            );
            reject(options.signal?.reason);
            this.#grant(name);
        };
        options.signal?.addEventListener("abort", abort, { once: true });
        this.#held.set(name, held);
        this.#waiting.set(name, [...waiting, hold]);
        this.#grant(name);
        await granted.finally(() => options.signal?.removeEventListener("abort", abort));

        // run the callback, then release the hold if a crash did not
        try {
            return await callback({ name, mode });
        } finally {
            this.#held.set(
                name,
                (this.#held.get(name) ?? []).filter((each) => each !== hold),
            );
            this.#grant(name);
        }
    }

    /** Grant the waiting requests that fit beside the holders, in request order. */
    #grant(name: string): void {
        const held = this.#held.get(name) ?? [];
        const waiting = this.#waiting.get(name) ?? [];
        while (waiting[0] !== undefined && fits(held, waiting[0].mode)) {
            const hold = waiting[0];
            waiting.shift();
            held.push(hold);
            hold.grant();
        }
    }
}

/** An open port of a simulated broadcast channel. */
interface SimulatedPort {
    /** The node that opened it. */
    readonly node: string;
    /** Its listeners. */
    readonly listeners: Set<(message: unknown) => void>;
    /** Whether it closed. */
    isClosed: boolean;
}

/** One origin's broadcast channels, shared by every node of a browser simulation. */
export class SimulatedBroadcast {
    /** The scheduler deliveries count on, which a listener's failure fails. */
    readonly #scheduler: SimulatedScheduler;
    /** The open ports of each channel by name. */
    readonly #ports = new Map<string, Set<SimulatedPort>>();

    /** Deliver messages on a scheduler. */
    constructor(scheduler: SimulatedScheduler) {
        this.#scheduler = scheduler;
    }

    /** Read a node's view of the channels, its ports closed once it crashes. */
    of(node: string): Broadcast {
        return { open: (name) => this.#open(node, name) };
    }

    /** Close a crashed node's ports. */
    release(node: string): void {
        for (const ports of this.#ports.values()) {
            for (const port of ports) {
                if (port.node === node) {
                    port.isClosed = true;
                    ports.delete(port);
                }
            }
        }
    }

    /** Open a node's port of a named channel. */
    #open(node: string, name: string): BroadcastPort {
        // add the port to the channel's ports
        const ports = this.#ports.get(name) ?? new Set();
        this.#ports.set(name, ports);
        const port: SimulatedPort = { node, listeners: new Set(), isClosed: false };
        ports.add(port);

        return {
            send: (message) => {
                // refuse a closed port, as BroadcastChannel does
                if (port.isClosed) {
                    throw new DOMException("the broadcast port is closed", "InvalidStateError");
                }

                // deliver a copy after this turn to the other ports still open then
                const copy: unknown = structuredClone(message);
                const others = [...ports].filter((each) => each !== port);
                this.#scheduler
                    .task(() =>
                        Promise.resolve().then(() => {
                            // fail the world with each listener's error, as a browser reports it
                            for (const error of deliver(others, copy)) {
                                this.#scheduler.fail(error);
                            }
                        }),
                    )
                    .catch((error: unknown) => {
                        // report a failure other than the world's, which the world reports itself
                        if (error !== this.#scheduler.failure?.error) {
                            reportError(error);
                        }
                    });
            },
            on: (listener) => {
                port.listeners.add(listener);

                return { [Symbol.dispose]: () => port.listeners.delete(listener) };
            },
            close: () => {
                port.isClosed = true;
                ports.delete(port);
            },
        };
    }
}

/** Report whether a request of a mode fits beside a lock's holders. */
function fits(held: readonly LockHold[], mode: LockMode): boolean {
    return held.length === 0 || (mode === "shared" && held.every((hold) => hold.mode === "shared"));
}

/** Deliver a message to each open port's listeners, answering what they threw. */
function deliver(ports: readonly SimulatedPort[], message: unknown): unknown[] {
    // call every listener, collecting what they throw
    const errors: unknown[] = [];
    for (const port of ports.filter((each) => !each.isClosed)) {
        for (const listener of port.listeners) {
            try {
                listener(message);
            } catch (error) {
                errors.push(error);
            }
        }
    }

    return errors;
}

/** A node's display: 60 Hz frames and idle periods on the simulated clock, media and visibility. */
export class SimulatedDisplay implements Display {
    /** The simulated time. */
    readonly #clock: SimulatedClock;
    /** Whether each media query matches, false for any other. */
    #media: Readonly<Record<string, boolean>>;
    /** The list of each query asked, which hears of its changes. */
    readonly #lists = new Map<string, SimulatedMediaQueryList>();
    /** Whether the page is visible or hidden. */
    #visibility: DocumentVisibilityState = "visible";
    /** What waits for the page to be visible or hidden. */
    readonly #waiting = new Map<() => void, DocumentVisibilityState>();
    /** The listeners to call as the page leaves. */
    readonly #leaving = new Set<() => void>();
    /** The listeners to call as the page comes back. */
    readonly #returning = new Set<() => void>();

    /** Show frames on a clock, matching the given media queries. */
    constructor(clock: SimulatedClock, media: Readonly<Record<string, boolean>>) {
        this.#clock = clock;
        this.#media = media;
    }

    /** Wait for the next frame of the 60 Hz display, answering its time. */
    async frame(signal?: AbortSignal): Promise<number> {
        // wait until the next frame's millisecond
        const now = this.#clock.now();
        const next = Math.floor((now * FRAMES_PER_SECOND) / 1000) + 1;
        const at = Math.ceil((next * 1000) / FRAMES_PER_SECOND);
        await this.#clock.sleep(at - now, signal);

        return this.#clock.now();
    }

    /** Wait for an idle period, which comes once other work at this time settles. */
    async idle(_timeout?: number, signal?: AbortSignal): Promise<void> {
        await this.#clock.sleep(0, signal);
    }

    /** Follow a media query, matching as the emulated media set it. */
    media(query: string): MediaQueryList {
        // answer the query's one list, which hears of its changes
        const known = this.#lists.get(query);
        if (known !== undefined) {
            return known;
        }
        const list = new SimulatedMediaQueryList(query, this.#media[query] ?? false);
        this.#lists.set(query, list);

        return list;
    }

    /** Read whether the page is visible or hidden. */
    visibility(): DocumentVisibilityState {
        return this.#visibility;
    }

    /** Wait until the page is visible or hidden, at once when it is. */
    async until(visibility: DocumentVisibilityState, signal?: AbortSignal): Promise<void> {
        // return at once when it is
        signal?.throwIfAborted();
        if (this.#visibility === visibility) {
            return;
        }

        // wait for the change unless the signal aborts first
        const { promise, resolve } = Promise.withResolvers<void>();
        this.#waiting.set(resolve, visibility);
        try {
            await (signal === undefined ? promise : abortable(promise, signal));
        } finally {
            this.#waiting.delete(resolve);
        }
    }

    /** Call a listener each time the page leaves, until disposed. */
    onLeave(listener: () => void): Disposable {
        this.#leaving.add(listener);

        return { [Symbol.dispose]: () => void this.#leaving.delete(listener) };
    }

    /** Call a listener each time the page comes back, until disposed. */
    onReturn(listener: () => void): Disposable {
        this.#returning.add(listener);

        return { [Symbol.dispose]: () => void this.#returning.delete(listener) };
    }

    /** Take the page away, as a person does who opens another address. */
    leave(): void {
        for (const listener of this.#leaving) {
            listener();
        }
    }

    /** Bring the page back from the page cache, as a person does who goes back. */
    return(): void {
        for (const listener of this.#returning) {
            listener();
        }
    }

    /** Show or hide the page, as a person switching tabs does. */
    turn(visibility: DocumentVisibilityState): void {
        this.#visibility = visibility;
        for (const [resolve, wanted] of this.#waiting) {
            if (wanted === visibility) {
                resolve();
            }
        }
    }

    /** Change whether media queries match, as Playwright's `emulateMedia` does. */
    emulate(media: Readonly<Record<string, boolean>>): void {
        this.#media = { ...this.#media, ...media };
        for (const [query, matches] of Object.entries(media)) {
            this.#lists.get(query)?.change(matches);
        }
    }
}

/** A media query whose result the simulated display sets. */
class SimulatedMediaQueryList extends EventTarget implements MediaQueryList {
    /** The query. */
    readonly media: string;
    /** The change handler. */
    onchange: ((this: MediaQueryList, event: MediaQueryListEvent) => unknown) | null = null;
    /** Whether the query matches now. */
    #matches: boolean;
    /** The event listener each deprecated listener added through. */
    readonly #listeners = new WeakMap<(event: MediaQueryListEvent) => void, EventListener>();

    /** Answer a query with its current result. */
    constructor(media: string, matches: boolean) {
        super();
        this.media = media;
        this.#matches = matches;
    }

    /** Whether the query matches. */
    get matches(): boolean {
        return this.#matches;
    }

    /** Take changes the deprecated way. */
    addListener(listener: ((event: MediaQueryListEvent) => void) | null): void {
        // add the listener once, through a listener of change events
        if (listener !== null && !this.#listeners.has(listener)) {
            const added = (event: Event) => {
                if (event instanceof SimulatedMediaQueryListEvent) {
                    listener(event);
                }
            };
            this.#listeners.set(listener, added);
            this.addEventListener("change", added);
        }
    }

    /** Stop taking changes the deprecated way. */
    removeListener(listener: ((event: MediaQueryListEvent) => void) | null): void {
        const added = listener === null ? undefined : this.#listeners.get(listener);
        if (listener !== null && added !== undefined) {
            this.#listeners.delete(listener);
            this.removeEventListener("change", added);
        }
    }

    /** Set whether the query matches, telling the handler and the listeners when it changes. */
    change(matches: boolean): void {
        // tell of a result that differs
        if (matches !== this.#matches) {
            this.#matches = matches;
            const event = new SimulatedMediaQueryListEvent(this.media, matches);
            this.onchange?.(event);
            this.dispatchEvent(event);
        }
    }
}

/** The event a simulated media query fires once its result changes. */
class SimulatedMediaQueryListEvent extends Event implements MediaQueryListEvent {
    /** The query. */
    readonly media: string;
    /** Whether the query matches now. */
    readonly matches: boolean;

    /** Tell of a query's new result. */
    constructor(media: string, matches: boolean) {
        super("change");
        this.media = media;
        this.matches = matches;
    }
}

/** A node's pushes, whose subscription and notifications a test reads. */
export class SimulatedPush implements Push {
    /** The person's answer to the browser's prompt. */
    readonly #answer: PushPermission;
    /** The permission now. */
    #permission: PushPermission;
    /** The server's key of the subscription, undefined without one. */
    key: string | undefined;
    /** The tags of the notifications on screen. */
    tags: readonly string[] = [];
    /** What opens a pressed notification in the page. */
    readonly #listeners = new Set<(data: unknown) => void>();

    /** Prompt the person once, with their answer. */
    constructor(answer: PushPermission = "granted") {
        this.#answer = answer;
        this.#permission = answer === "unsupported" ? answer : "default";
    }

    /** Read the permission. */
    permission(): PushPermission {
        return this.#permission;
    }

    /** Answer the browser's prompt. */
    async request(): Promise<PushPermission> {
        this.#permission = this.#answer;

        return this.#permission;
    }

    /** Report whether the browser has a subscription. */
    async isSubscribed(): Promise<boolean> {
        return this.key !== undefined;
    }

    /** Subscribe with a server's key, to RFC 8291's example browser. */
    async subscribe(key: string): Promise<PushSubscription> {
        this.key = key;

        return { url: PUSH_URL, keys: PUSH_KEYS };
    }

    /** Remove the subscription and every notification. */
    async unsubscribe(): Promise<void> {
        this.key = undefined;
        this.tags = [];
    }

    /** Open what the person presses in this page. */
    onPress(open: (data: unknown) => void): () => void {
        this.#listeners.add(open);

        return () => void this.#listeners.delete(open);
    }

    /** Press a notification. */
    press(data: unknown): void {
        for (const open of this.#listeners) {
            open(data);
        }
    }

    /** Close the notifications with some tags. */
    async close(tags: readonly string[]): Promise<void> {
        this.tags = this.tags.filter((tag) => !tags.includes(tag));
    }
}

/** A node's browser environment: a browser's effects, each the simulated one a test controls. */
export type SimulatedBrowserEnvironment = Omit<Environment<"workers">, BrowserCapability> & {
    /** The node's storage. */
    readonly storage: SimulatedStorage;
    /** The origin's locks, shared by every node. */
    readonly locks: LockManager;
    /** The origin's broadcast channels, shared by every node. */
    readonly broadcast: Broadcast;
    /** The node's session history. */
    readonly navigation: MemoryNavigation;
    /** The node's display. */
    readonly display: SimulatedDisplay;
    /** The node's service workers, of which a simulation runs none. */
    readonly serviceWorker: ServiceWorkerContainer;
    /** The node's pushes. */
    readonly push: SimulatedPush;
};

/** What a browser simulation starts each node with. */
export interface BrowserSimulationOptions {
    /** The URL each node's session history starts at. */
    readonly url?: string;
    /** Whether each media query matches on each node's display, false for any other. */
    readonly media?: Readonly<Record<string, boolean>>;
    /** The state of each node's persistent-storage permission, granted by default. */
    readonly persistentStorage?: PermissionState;
    /** Each person's answer to the notification prompt, granted by default. */
    readonly push?: PushPermission;
}

/** The browser half of a simulation: each node's environment with a browser's capabilities. */
export class BrowserSimulation {
    /** The simulation the nodes run in. */
    readonly #simulation: Simulation;
    /** What each node's browser starts with. */
    readonly #options: BrowserSimulationOptions;
    /** Each node's browser environment, made once. */
    readonly #environments = new Map<string, SimulatedBrowserEnvironment>();
    /** The origin's locks every node shares. */
    readonly locks = new LockTable();
    /** The origin's broadcast channels every node shares. */
    readonly broadcast: SimulatedBroadcast;

    /** Give a simulation's nodes browsers that start as the options say. */
    constructor(simulation: Simulation, options: BrowserSimulationOptions = {}) {
        // store the simulation and its options, and open the shared channels
        this.#simulation = simulation;
        this.#options = options;
        this.broadcast = new SimulatedBroadcast(simulation.scheduler);

        // release a crashed node's locks and ports
        simulation.onCrash((node) => {
            this.locks.release(node);
            this.broadcast.release(node);
        });
    }

    /** Read a node's environment with its browser, the same one on each call. */
    environment(node: string): SimulatedBrowserEnvironment {
        // answer the node's browser made before
        const known = this.#environments.get(node);
        if (known !== undefined) {
            return known;
        }

        // give the node a browser's base and threads, and a browser on the node's clock
        const { files, process, server, host, ...base } = this.#simulation.environment(node);
        const { clock } = this.#simulation;
        const options = this.#options;
        const environment = {
            ...base,
            storage: new SimulatedStorage(options.persistentStorage),
            locks: this.locks.of(node),
            broadcast: this.broadcast.of(node),
            navigation: new MemoryNavigation(options.url ?? URL_START),
            display: new SimulatedDisplay(clock, options.media ?? {}),
            serviceWorker: ServiceWorkerContainer.none,
            push: new SimulatedPush(options.push),
        };
        this.#environments.set(node, environment);

        return environment;
    }
}

/** The runtime a page's nodes run on: a fixed build. */
const PAGE_RUNTIME = { revision: "0".repeat(40), isStandalone: false } as const;

/** A page running simulations: worlds in memory, on the platform's crypto and network. */
export class BrowserSimulationRuntime implements SimulationRuntime {
    /** The platform's WebCrypto operations. */
    readonly crypto = Crypto.system;
    /** The platform's compression streams. */
    readonly compression = Compression.system;
    /** The server of a page, which cannot listen. */
    readonly server: Server = {
        http: () => {
            throw new TypeError("a page cannot listen for requests");
        },
        socket: async () => {
            throw new TypeError("a page cannot listen for connections");
        },
    };

    /** The host's process, which a page has none of. */
    readonly host = undefined;

    /** Find no command, as a page has no host files. */
    which(): undefined {
        return undefined;
    }

    /** The page's own network. */
    get network(): Network {
        return BrowserEnvironment.system.network;
    }

    /** Name a world's root and home, which live in memory. */
    open(name: string): { readonly root: string; readonly home: string } {
        const root = `/destack-simulation-${name}`;

        return { root, home: `${root}/home` };
    }

    /** Remove a world's root, which a page keeps in memory alone. */
    remove(): Promise<void> {
        return Promise.resolve();
    }

    /** Refuse the host's files, which a page lacks. */
    files(): never {
        throw new TypeError("a page has no files of its own: keep a world's files in memory");
    }

    /** Read the process a node runs as: the page's, in the world's root. */
    process(root: string, home: string): ProcessOptions {
        return {
            arguments: [],
            variables: { HOME: home },
            workingDirectory: root,
            id: 1,
            userId: undefined,
            executable: "",
            script: "",
            runtime: PAGE_RUNTIME,
        };
    }

    /** Refuse a bridge, as a page runs no host processes. */
    bridge(): never {
        throw new TypeError("a page runs no host processes to bridge");
    }
}
