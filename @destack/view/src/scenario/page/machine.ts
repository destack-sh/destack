import { type Authentication, Caller } from "@destack/access";
import { AccountError } from "@destack/account/error";
import { TOKEN_LIFETIME_MILLISECONDS } from "@destack/access/token";
import {
    type ClientSocket,
    type Environment,
    type Network,
    MemoryWebSocket,
    WebSocketClosure,
    WebSocketUpgrade,
    waitAborted,
} from "@destack/environment";
import {
    CONNECTION_SCOPE_PARAMETER,
    ObjectError,
    ObjectStorePath,
    PackageMount,
    ScopePath,
} from "@destack/object";
import { ObjectConnection } from "@destack/object/client";
import type { ObjectStore } from "@destack/object/server";
import { Health, ObjectConnectionHost, Server } from "@destack/object/server";
import type { PackageId } from "@destack/package";
import { ResourceContext } from "@destack/resource/context";
import { present, schema } from "@destack/schema";
import { Scope, type Subject } from "@destack/sync";
import type { MemoryPort } from "./port.ts";

/** The origin a memory space's homes serve at, which no request leaves the page for. */
const MEMORY_ORIGIN = "https://memory.invalid";

/** The status accepting a socket's upgrade, Switching Protocols (RFC 9110 15.2.2). */
const SWITCHING_PROTOCOLS = 101;

/** How long a home's server drains its calls as the page closes it, a tenth of a second. */
const DRAIN_MILLISECONDS = 100;

/** A request from a browser's driver, its body in base64. */
export const MachineRequest = schema.object({
    /** The method, such as `PUT`. */
    method: schema.string().min(1),
    /** The URL. */
    url: schema.url(),
    /** The headers. */
    headers: schema.record(schema.string(), schema.string()),
    /** The body, null for none. */
    body: schema.base64().nullable(),
});
/** A request from a browser's driver. */
export type MachineRequest = schema.Infer<typeof MachineRequest>;

/** A response to a browser's driver, its body in base64. */
export const MachineResponse = schema.object({
    /** The status. */
    status: schema.number().int(),
    /** The headers. */
    headers: schema.record(schema.string(), schema.string()),
    /** The body. */
    body: schema.base64(),
});
/** A response to a browser's driver. */
export type MachineResponse = schema.Infer<typeof MachineResponse>;

/** The machine of a memory space, serving its homes over memory sockets and requests. */
export class MemoryMachine {
    /** The person, whom every socket comes from. */
    readonly #person: Subject;
    /** The environment the servers and connections run in. */
    readonly #environment: Environment;
    /** The served homes by scope: a server per package and their sockets. */
    readonly #homes = new Map<
        string,
        { readonly servers: ReadonlyMap<string, Server>; readonly sockets: ObjectConnectionHost }
    >();
    /** The port to the framing page, which homes the space, or null on that page. */
    readonly #host: MemoryPort | null;
    /** The device's open sockets by the scope they reach, which going offline closes. */
    readonly #open = new Map<ClientSocket, string>();
    /** The scopes whose machine is off, which answer nothing. */
    readonly #off = new Set<string>();
    /** The scopes the device is cut from, whose messages wait, each settling once healed. */
    readonly #partitions = new Map<string, PromiseWithResolvers<void>>();
    /** Whether the device is offline, refusing new sockets until it joins again. */
    #isOffline = false;
    /** Whether the device's person signed out. */
    #isSignedOut = false;
    /** Settles as the device next leaves or joins the network, for the waits on its link. */
    #changed = Promise.withResolvers<void>();

    /** Create the machine of the person's device, with a port on a framed page. */
    constructor(person: Subject, environment: Environment, host: MemoryPort | null) {
        this.#person = person;
        this.#environment = environment;
        this.#host = host;
    }

    /** Serve a home at its scopes' paths, as a machine serves the scopes it homes. */
    serve(home: ObjectStore, scopes: readonly string[]): void {
        // serve each package of the home
        const sockets = new ObjectConnectionHost(this.#environment.telemetry);
        const servers = new Map(
            home.packages.map((handler) => [
                handler.package.id,
                Server.start({
                    environment: this.#environment,
                    ...handler,
                    // serve every scope at the universe's home, as the scopes people own live there
                    ...(home.scope === Scope.universe.id ? {} : { scopes: [home.scope] }),
                    resources: new ResourceContext(),
                    health: new Health(`memory:${home.scope}`, this.#environment.telemetry),
                    drainTimeout: DRAIN_MILLISECONDS,
                    sockets: sockets.sockets,
                    authorizeMachine: async () => {},
                    authenticate: async () => this.#authenticate(handler.package.id),
                }),
            ]),
        );

        // connect through the first package
        const [first] = servers;
        const [packageId, server] = present(first, `a package of the home of '${home.scope}'`);
        sockets.serve(packageId, {
            sockets: {
                ...server.sockets,
                message: async (socket, message) => {
                    await this.#joined(scopes);
                    await server.sockets.message(socket, message);
                },
            },
        });

        // route each scope's sockets and requests to it
        for (const scope of scopes) {
            this.#homes.set(scope, { servers, sockets });
        }
    }

    /** Answer a request to a home's package below its scope's path. */
    async fetch(request: Request): Promise<Response> {
        // find the scope's home
        const url = new URL(request.url);
        const scoped = present(ScopePath.parse(url.pathname), `the scope of '${url.pathname}'`);
        const home = present(this.#homes.get(scoped.scope), `the home of '${scoped.scope}'`);

        // refuse a scope whose machine is off
        this.#requireOn(scoped.scope);

        // push to the home's store, confined to the scope
        if (scoped.path === ObjectStorePath.push) {
            const confined = MemoryMachine.#confined(scoped.scope, scoped.path);

            return await MemoryMachine.#store(home.servers).fetch(new Request(confined, request));
        }

        // refuse an unserved package
        url.pathname = scoped.path;
        const mounted = present(PackageMount.of(new Request(url, request)), "the package mount");
        const server = home.servers.get(mounted.packageId);
        if (server === undefined) {
            throw ObjectError.of("PACKAGE_NOT_FOUND", `package '${mounted.packageId}' not found`);
        }

        return await server.fetch(mounted.request);
    }

    /** Answer a base64 request from a browser's driver. */
    async exchange(sent: MachineRequest): Promise<MachineResponse> {
        // answer the request
        const body = sent.body === null ? null : Uint8Array.fromBase64(sent.body);
        const request = new Request(sent.url, { method: sent.method, headers: sent.headers, body });
        const response = await this.fetch(request);

        // read the answer whole
        const bytes = new Uint8Array(await response.arrayBuffer());

        return {
            status: response.status,
            headers: Object.fromEntries(response.headers),
            body: bytes.toBase64(),
        };
    }

    /** Connect the device to a scope's home, opening enclosing homes' connections as asked. */
    connect(scope: string): ObjectConnection {
        // read the device's network
        const device = this.#environment.network;
        const network = this.network(device);

        // answer a request at the home on this page, else at the framing page through the driver
        const fetch =
            this.#host === null ? (request: Request) => this.fetch(request) : device.fetch;

        // count a call over a cut link from its heal on, as the world settles without it before
        const { scheduler } = this.#environment;
        const linked: Environment["scheduler"] = {
            ...scheduler,
            task: (start) => {
                // count a call over a whole link
                const partition = this.#partitions.get(scope);
                if (partition === undefined) {
                    return scheduler.task(start);
                }

                // start the call, whose caller takes its failure
                const running = start();
                partition.promise
                    .then(() => scheduler.task(async () => Promise.allSettled([running])))
                    .catch((error: unknown) => globalThis.reportError(error));

                return running;
            },
        };

        return ObjectConnection.at(MEMORY_ORIGIN, scope, {
            network: {
                fetch: this.network({ ...device, fetch }).fetch,
                websocket: (url, protocols = []) => this.socket(url, [protocols].flat()),
            },
            environment: { ...this.#environment, network, scheduler: linked },
        });
    }

    /** Whether the device is cut from any home. */
    get isCut(): boolean {
        return this.#partitions.size > 0;
    }

    /** Cut the device from a scope's home, whose answers wait without telling the device. */
    partition(scope: string): void {
        if (!this.#partitions.has(scope)) {
            this.#partitions.set(scope, Promise.withResolvers());
        }
    }

    /** Join the device to a scope's home again, delivering what waited, or to every home. */
    heal(scope?: string): void {
        const scopes = scope === undefined ? [...this.#partitions.keys()] : [scope];
        for (const each of scopes) {
            this.#partitions.get(each)?.resolve();
            this.#partitions.delete(each);
        }
    }

    /** Take the device offline, or turn off the machine of a scope, until it rejoins. */
    isolate(scope?: string): void {
        // close the scope's sockets, as the relay does once its machine leaves
        if (scope !== undefined) {
            this.#off.add(scope);
            for (const [socket, reached] of this.#open) {
                if (reached === scope) {
                    this.#open.delete(socket);
                    socket.close(WebSocketClosure.goingAway, "");
                }
            }

            return;
        }

        // refuse taking an offline device offline
        if (this.#isOffline) {
            throw new TypeError("device is invalid: it is offline already");
        }
        this.#isOffline = true;
        this.#change();

        // drop its sockets without a close frame, as a lost network does
        for (const socket of this.#open.keys()) {
            socket.close(WebSocketClosure.abnormal, "");
        }
        this.#open.clear();
    }

    /** End the person's sign-in. */
    signOut(): void {
        // refuse a second sign-out
        if (this.#isSignedOut) {
            throw new TypeError("person is invalid: they signed out already");
        }
        this.#isSignedOut = true;

        // close its sockets
        for (const socket of this.#open.keys()) {
            socket.close(WebSocketClosure.goingAway, "");
        }
        this.#open.clear();
    }

    /** Bring the device back online, telling the waits on its link, or turn a machine on again. */
    rejoin(scope?: string): void {
        // answer for the scope again
        if (scope !== undefined) {
            this.#off.delete(scope);

            return;
        }

        // refuse bringing an online device online
        if (!this.#isOffline) {
            throw new TypeError("device is invalid: it is online already");
        }
        this.#isOffline = false;
        this.#change();
    }

    /** Settle the waits for a change of the device's link. */
    #change(): void {
        this.#changed.resolve();
        this.#changed = Promise.withResolvers<void>();
    }

    /** Settle once the device's link next goes down or comes back, or once aborted. */
    async #waitLink(isLeaving: boolean, signal: AbortSignal): Promise<void> {
        do {
            await Promise.race([this.#changed.promise, waitAborted(signal)]);
        } while (!signal.aborted && this.#isOffline !== isLeaving);
    }

    /** Read the device's network: the page's, whose link comes back as the machine rejoins it. */
    network(network: Network): Network {
        // read the link at each call
        const isOffline = () => this.#isOffline;

        return {
            origin: network.origin,
            fetch: async (request, options) => {
                // fail while offline, as a browser's fetch rejects without a network
                if (isOffline()) {
                    throw new TypeError("network is invalid: the device is offline");
                }

                // fetch as the world's task, which the world settles before each step
                return await this.#environment.scheduler.task(async () =>
                    network.fetch(request, options),
                );
            },
            connect: (address, options) => network.connect(address, options),
            websocket: (url, protocols) => network.websocket(url, protocols),
            forward: (upgrade, url) => network.forward(upgrade, url),
            resolve: (hostname) => network.resolve(hostname),
            online: (signal) => this.#waitLink(false, signal),
            offline: (signal) => this.#waitLink(true, signal),
            get isOnline() {
                return !isOffline();
            },
        };
    }

    /** Close the homes' servers. */
    async close(): Promise<void> {
        const servers = new Set(
            [...this.#homes.values()].flatMap((home) => [...home.servers.values()]),
        );
        await Promise.all([...servers].map(async (server) => server.close()));
    }

    /** Open a socket to the home of the scope its URL's path names, here or on the framing page. */
    socket(url: string, protocols: readonly string[]): ClientSocket {
        // fail without reaching the home while offline, in a later task as a browser's socket does
        if (this.#isOffline) {
            const failed = new MemoryWebSocket(
                url,
                () => {},
                () => {},
            );
            this.#environment.scheduler
                .task(async () => {
                    await this.#environment.scheduler.yield();
                    failed.closed(WebSocketClosure.abnormal, "");
                })
                .catch((error: unknown) => globalThis.reportError(error));

            return failed;
        }

        // open the socket on the framing page
        const { scope } = present(ScopePath.parse(new URL(url).pathname), `the scope of '${url}'`);
        if (this.#host !== null) {
            const relayed = this.#host.socket(url, protocols);
            this.#track(relayed, scope);

            return relayed;
        }

        // confine the upgrade to the scope its path names, as a machine's gateway does
        const home = present(this.#homes.get(scope), `the home of '${scope}'`);
        const server = MemoryMachine.#store(home.servers);
        const confined = MemoryMachine.#confined(scope, ObjectStorePath.connect);
        const upgrade = WebSocketUpgrade.to(confined, protocols);

        // accept it at the home as the world's task, which the world settles before each step
        const socket = home.sockets.open(
            async () =>
                this.#environment.scheduler.task(async () => {
                    this.#requireOn(scope);

                    return MemoryMachine.#accepted(await server.accept(upgrade));
                }),
            WebSocketUpgrade.to(url, protocols),
        );

        // track the socket
        this.#track(socket, scope);

        return socket;
    }

    /** Read the server a home's store connects through: its first package's. */
    static #store(servers: ReadonlyMap<string, Server>): Server {
        const [server] = servers.values();

        return present(server, "the server of a home's store");
    }

    /** Write the URL of a path of a home's store, confined to a scope. */
    static #confined(scope: string, path: string): string {
        const url = new URL(path, MEMORY_ORIGIN);
        url.searchParams.set(CONNECTION_SCOPE_PARAMETER, scope);

        return url.href;
    }

    /** Refuse a scope whose machine is off, as the machine asked for it does. */
    #requireOn(scope: string): void {
        if (this.#off.has(scope)) {
            throw AccountError.of(
                "MACHINE_UNAVAILABLE",
                `machine '${scope}' is unavailable: it is off or offline`,
            );
        }
    }

    /** Settle once the device is cut from none of some scopes. */
    async #joined(scopes: readonly string[]): Promise<void> {
        const cuts = scopes.flatMap((scope) => this.#partitions.get(scope) ?? []);
        await Promise.all(cuts.map(async ({ promise }) => promise));
    }

    /** Track an open socket until it closes, so that going offline closes it. */
    #track(socket: ClientSocket, scope: string): void {
        this.#open.set(socket, scope);
        socket.addEventListener("close", () => this.#open.delete(socket), { once: true });
    }

    /** Pass on a home's acceptance of a socket, failing with the home's answer otherwise. */
    static async #accepted(answer: Response): Promise<Response> {
        if (answer.status !== SWITCHING_PROTOCOLS && !answer.ok) {
            throw new TypeError(
                `socket is refused: the home answered ${String(answer.status)} '${await answer.text()}'`,
            );
        }

        return answer;
    }

    /** Vouch for the person on a socket to a package, as the device's one person. */
    #authenticate(audience: PackageId): Authentication {
        // refuse a signed-out person
        if (this.#isSignedOut) {
            throw AccountError.of(
                "SESSION_UNAUTHENTICATED",
                "authentication required: the person's grant or sign-in ended",
            );
        }
        const now = this.#environment.clock.now();

        return {
            caller: Caller.of(this.#person),
            credential: {
                kind: this.#person.type,
                id: this.#person.id,
                audience,
                verifiedAt: now,
                expiresAt: now + TOKEN_LIFETIME_MILLISECONDS,
            },
        };
    }
}
