import { type Authentication, Caller } from "@destack/access";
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
import { CONNECTION_SCOPE_PARAMETER, ObjectStorePath } from "@destack/object";
import { ObjectConnection } from "@destack/object/client";
import type { ObjectStore } from "@destack/object/server";
import { Health, ObjectConnectionHost, Server } from "@destack/object/server";
import type { PackageId } from "@destack/package";
import { ResourceContext } from "@destack/resource/context";
import { present } from "@destack/schema";
import { Scope, type Subject } from "@destack/sync";
import { ScopePath } from "../../declare/context.ts";
import type { MemoryPort } from "./port.ts";

/** The origin a memory space's homes serve at, which no request leaves the page for. */
const MEMORY_ORIGIN = "https://memory.invalid";

/** The status accepting a socket's upgrade, Switching Protocols (RFC 9110 15.2.2). */
const SWITCHING_PROTOCOLS = 101;

/** How long a home's server drains its calls as the page closes it, a tenth of a second. */
const DRAIN_MILLISECONDS = 100;

/** A memory space's machine: its homes, or its framing page's, served over memory sockets. */
export class MemoryMachine {
    /** The person, whom every socket comes from. */
    readonly #person: Subject;
    /** The environment the servers and connections run in. */
    readonly #environment: Environment;
    /** The served homes by scope: each one's server and the host keeping its sockets. */
    readonly #homes = new Map<
        string,
        { readonly server: Server; readonly sockets: ObjectConnectionHost }
    >();
    /** The port to the framing page homing the space, null on the page homing it. */
    readonly #host: MemoryPort | null;
    /** The device's open sockets, which going offline closes. */
    readonly #open = new Set<ClientSocket>();
    /** Whether the device is offline, refusing new sockets until it joins again. */
    #isOffline = false;
    /** Settles at the device's next rejoin, for the waits on its link. */
    #back = Promise.withResolvers<void>();

    /** Create the machine of the person's device, on the framing page's homes given its port. */
    constructor(person: Subject, environment: Environment, host: MemoryPort | null) {
        this.#person = person;
        this.#environment = environment;
        this.#host = host;
    }

    /** Serve a home at its scopes' paths, as a machine serves the scopes it homes. */
    serve(home: ObjectStore, scopes: readonly string[]): void {
        // serve the home's first package, which answers the store's connection as every package does
        const handler = present(home.packages[0], `a package of the home of '${home.scope}'`);
        const sockets = new ObjectConnectionHost(this.#environment.telemetry);
        const server = Server.start({
            environment: this.#environment,
            ...handler,
            // serve every scope at the universe's home, as the scopes people own live there
            ...(home.scope === Scope.universe.id ? {} : { scopes: [home.scope] }),
            resources: new ResourceContext(),
            health: new Health(`memory:${home.scope}`, this.#environment.telemetry),
            drainTimeout: DRAIN_MILLISECONDS,
            hibernation: sockets.hibernation,
            authorizeMachine: async () => {},
            authenticate: async () => this.#authenticate(handler.package.id),
        });
        sockets.serve(handler.package.id, server);

        // route each scope's sockets to it
        for (const scope of scopes) {
            this.#homes.set(scope, { server, sockets });
        }
    }

    /** Connect the device to a scope's home, opening enclosing homes' connections as asked. */
    connect(scope: string): ObjectConnection {
        return ObjectConnection.open({
            scope,
            url: ObjectConnection.url(`${MEMORY_ORIGIN}${ScopePath.of(scope)}`),
            homes: (home) => this.connect(home),
            websocket: (url, protocols) => this.socket(scope, url, protocols),
            environment: this.#environment,
        });
    }

    /** Take the device offline: close its sockets and refuse new ones until it rejoins. */
    isolate(): void {
        // refuse taking an offline device offline
        if (this.#isOffline) {
            throw new TypeError("device is invalid: it is offline already");
        }
        this.#isOffline = true;

        // drop its sockets without a close frame, as a lost network does
        for (const socket of this.#open) {
            socket.close(WebSocketClosure.abnormal, "");
        }
        this.#open.clear();
    }

    /** Bring the device back online, telling the waits on its link. */
    rejoin(): void {
        // refuse bringing an online device online
        if (!this.#isOffline) {
            throw new TypeError("device is invalid: it is online already");
        }
        this.#isOffline = false;

        // tell the waits on its link, and wait anew for the next rejoin
        this.#back.resolve();
        this.#back = Promise.withResolvers<void>();
    }

    /** Settle once the device's link comes back, or once aborted, as the web's `online` event. */
    async online(signal: AbortSignal): Promise<void> {
        // wait for the next rejoin, or the abort
        await Promise.race([this.#back.promise, waitAborted(signal)]);
    }

    /** Read the device's network: the page's, whose link comes back as the machine rejoins it. */
    network(network: Network): Network {
        return {
            origin: network.origin,
            fetch: (request, options) => network.fetch(request, options),
            connect: (address, options) => network.connect(address, options),
            websocket: (url, protocols) => network.websocket(url, protocols),
            forward: (upgrade, url) => network.forward(upgrade, url),
            resolve: (hostname) => network.resolve(hostname),
            online: (signal) => this.online(signal),
        };
    }

    /** Close the homes' servers. */
    async close(): Promise<void> {
        const servers = new Set([...this.#homes.values()].map(({ server }) => server));
        await Promise.all([...servers].map(async (server) => server.close()));
    }

    /** Open a socket to a scope's home, here or at the host, failing while offline. */
    socket(scope: string, url: string, protocols: readonly string[]): ClientSocket {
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

        // open it at the host's home, keeping it for going offline to close
        if (this.#host !== null) {
            const relayed = this.#host.socket(scope, url, protocols);
            this.#keep(relayed);

            return relayed;
        }

        // confine the upgrade to the scope at its home's connection path, as a machine's gateway does
        const { server, sockets } = present(this.#homes.get(scope), `the home of '${scope}'`);
        const confined = new URL(`${MEMORY_ORIGIN}${ObjectStorePath.connect}`);
        confined.searchParams.set(CONNECTION_SCOPE_PARAMETER, scope);
        const upgrade = WebSocketUpgrade.to(confined.href, protocols);

        // accept it at the home as the world's task, which the world settles before each step
        const socket = sockets.open(
            async () =>
                this.#environment.scheduler.task(async () =>
                    MemoryMachine.#accepted(await server.accept(upgrade)),
                ),
            WebSocketUpgrade.to(url, protocols),
        );

        // keep it until it closes, for going offline to close
        this.#keep(socket);

        return socket;
    }

    /** Keep an open socket until it closes, for going offline to close. */
    #keep(socket: ClientSocket): void {
        this.#open.add(socket);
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
