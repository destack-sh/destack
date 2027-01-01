import { Caller, type Explanation } from "@destack/access";
import { ObjectStorePath } from "../declare/store.ts";
import { ScopePath } from "../declare/mount.ts";
import { TelemetryScope } from "@destack/telemetry";
import type * as sync from "@destack/sync";
import { Failure } from "@destack/error";
import { PAGE_BYTES, SyncError } from "@destack/sync";
import { Bearer } from "@destack/access/token";
import {
    type Digest,
    type Identifier,
    type JsonObject,
    JsonValue,
    present,
    schema,
    Format,
} from "@destack/schema";
import {
    Backoff,
    LASTING_FAILURE_MILLISECONDS,
    OUTAGE_RETRY,
    OUTAGE_WAIT,
    abortable,
    BearerProtocol,
    type ClientSocket,
    type Environment,
    type Network,
    NetworkError,
    REFUSAL_PROTOCOL,
    Outage,
    Random,
    runAfter,
    SocketProbe,
    Telemetry,
    WebSocketClosure,
} from "@destack/environment";
import {
    createORPCClient,
    ErrorEvent,
    isORPCErrorStatus,
    mapEventIterator,
    ORPCError,
} from "@orpc/client";
import { isAsyncIteratorObject } from "@orpc/shared";
import {
    StandardRPCJsonSerializer,
    StandardRPCLink,
    StandardRPCSerializer,
    type StandardLinkClient,
} from "@orpc/client/standard";
import type { StandardLazyResponse, StandardRequest } from "@orpc/standard-server";
import { ClientPeer } from "@orpc/standard-server-peer";
import { CallError } from "../error/call.ts";
import { ObjectError } from "../error/error.ts";
import { ListPage, MAX_PAGE_LIMIT } from "../method/page.ts";
import { ObjectDescription } from "../object/description.ts";
import { LIST_METHOD, type ObjectType } from "../object/object.ts";
import type { ProcedureClient } from "../procedure/index.ts";
import { traceCalls } from "../procedure/telemetry.ts";
import { procedureHeaders } from "../client/package.ts";
import { BOOKMARK_HEADER, Bookmark } from "../procedure/bookmark.ts";
import {
    ObjectConnectionState,
    ObjectRemote,
    type Push,
    type RoutedCall,
    Signer,
} from "./remote.ts";
import { Observable } from "../client/observable.ts";
import {
    type ObjectQueryInput,
    type PushResult,
    type ApplyResult,
    objectStoreProcedures,
    type StoreDescription,
    type ObjectStoreProcedures,
    type CheckRequest,
    type ObjectTypeRequest,
    type ObjectStorePage,
} from "./replica.ts";
import type { graph, Kind } from "@destack/package";
import { ObjectFileClient } from "../file/client.ts";
import type { SearchRequest, SearchResult } from "../client/search.ts";

/** The format of a store's connection, offered and selected as a WebSocket subprotocol. */
export const STORE_FORMAT = new Format("@destack/object", "store", { current: 33, oldest: 31 });

/** The text frame a client probes its socket's liveness with, which the server's host answers. */
export const CONNECTION_PING = "ping";

/** The text frame the server's host answers a liveness probe with. */
export const CONNECTION_PONG = "pong";

/** Close reason sent when a parked socket drops a frame or wakes, safe for one retry. */
export const SLEEP_RESTART_REASON = "the instance slept: open anew";

/** How often a client probes its socket in milliseconds, a dead one showing within two probes. */
const HEARTBEAT_MILLISECONDS = 10_000;

/** The query parameter confining a connection to one scope, which a forwarding gateway sets. */
export const CONNECTION_SCOPE_PARAMETER = "scope";

/** The state of an open WebSocket (WHATWG WebSockets 4). */
const OPEN = 1;

/** A page of a list method's rows. */
const PAGE = ListPage.schema(schema.jsonObject());

/** The store procedures a connection calls, as one router. */
const STORE_ROUTER = { store: objectStoreProcedures };

/** One socket a connection opened, with the peer numbering its calls. */
interface Opened {
    /** The URL the socket opened at. */
    readonly url: string;
    /** The socket. */
    readonly socket: ClientSocket;
    /** The peer encoding the calls and decoding their answers and pages. */
    readonly peer: ClientPeer;
    /** The probe telling whether the other end answers. */
    readonly probe: SocketProbe;
}

/** Where a connection opens its sockets: at a URL, or where it is located at each opening. */
export type ObjectConnectionTarget =
    | {
          /** The URL of the store's connection, `ws:` or `wss:`. */
          readonly url: string;
      }
    | {
          /** Read where the store's connection is at each opening. */
          readonly locate: () => Promise<string>;
      };

/** Where and how a connection opens its sockets. */
export type ObjectConnectionOptions = ObjectConnectionTarget & ObjectConnectionSettings;

/** How a connection opens its sockets and calls through them. */
export interface ObjectConnectionSettings {
    /** The scope the follower replicates, absent for a connection to a whole home. */
    readonly scope?: string;
    /** Add the caller's credential to each opening and each call. */
    readonly authorize?: (request: Request) => Promise<Request>;
    /** Resolve a refusal, such as by stepping up, answering whether to call again. */
    readonly consent?: (refused: unknown) => Promise<boolean>;
    /** The watermarks each call requires and observes, shared with the caller's other clients. */
    readonly bookmark?: Bookmark;
    /** How the connection reaches its store, the environment's network by default. */
    readonly network?: Pick<Network, "fetch" | "websocket">;
    /** Read the connection URL of the machine serving a moved scope, absent to follow no moves. */
    readonly machine?: (machine: Identifier<"machine">) => string;
    /** Open the connection of an enclosing scope's home whose rows the follower changes. */
    readonly homes?: (scope: string) => ObjectConnection;
    /** Read a signer's credential. */
    readonly signing?: (signer: Signer) => (request: Request) => Promise<Request>;
    /** The environment: the network opens the sockets, the clock and randomness name calls. */
    readonly environment: Environment;
}

/** A scope's calls and follows over a store's socket, which the origin's scopes share. */
export class ObjectConnection implements ObjectRemote {
    /** The scope the follower replicates, absent for a connection to a whole home. */
    readonly scope: string | undefined;
    /** Where and how the connection opens its socket. */
    readonly #options: ObjectConnectionOptions;
    /** The socket, shared with the connections of the origin's other scopes. */
    readonly #shared: ObjectConnectionSocket;
    /** The socket to the machine serving the scope once it moved, which this connection owns. */
    #moved: ObjectConnectionSocket | undefined;
    /** The connections of enclosing scopes' homes, shared by the socket's callers. */
    readonly #homes: Map<string, ObjectConnection>;
    /** The connection of each signer, by its key. */
    readonly #signers = new Map<string, ObjectConnection>();

    /** Connect a scope over a socket, requiring the scope for a connection with enclosing homes. */
    private constructor(
        scope: string | undefined,
        options: ObjectConnectionOptions,
        socket: ObjectConnectionSocket,
        homes = new Map<string, ObjectConnection>(),
    ) {
        // take the scope, its options, the shared socket and homes, refusing enclosing homes without a scope
        this.scope = scope;
        this.#options = options;
        this.#shared = socket;
        this.#homes = homes;
        if (options.homes !== undefined) {
            present(scope, "the scope the enclosing homes enclose");
        }
    }

    /** Connect to the store at a URL, opening the socket at the first call. */
    static open(options: ObjectConnectionOptions): ObjectConnection {
        const locate = "locate" in options ? options.locate : async () => options.url;

        return new ObjectConnection(
            options.scope,
            options,
            new ObjectConnectionSocket(options, locate),
        );
    }

    /** Connect another scope over the same socket. */
    at(scope: string): ObjectConnection {
        return new ObjectConnection(scope, this.#options, this.#shared);
    }

    /** Call over the same socket as another caller. */
    as(authorize: ((request: Request) => Promise<Request>) | undefined): ObjectConnection {
        // drop the credential for a caller without one
        const { authorize: _own, ...options } = this.#options;

        return new ObjectConnection(
            this.scope,
            authorize === undefined ? options : { ...options, authorize },
            this.#shared,
            this.#homes,
        );
    }

    /** The store procedures over the socket. */
    get store(): ProcedureClient<ObjectStoreProcedures> {
        return this.#socket.client(this.#options.authorize);
    }

    /** The socket serving the scope: its own after a move, else the origin's shared one. */
    get #socket(): ObjectConnectionSocket {
        return this.#moved ?? this.#shared;
    }

    /** Whether the socket serving the scope answers now, followed through each change. */
    get connection(): Observable<ObjectConnectionState> {
        return this.#socket.connection;
    }

    /** The URL the connection opens at, absent for one located at each opening. */
    get url(): string | undefined {
        return "url" in this.#options ? this.#options.url : undefined;
    }

    /** Open the client of the store's files, which sends as the caller. */
    async files(): Promise<ObjectFileClient> {
        // find where the store is mounted
        const { authorize, environment, network = environment.network } = this.#options;
        const url = storeAddress(await this.#socket.locate());

        return new ObjectFileClient({
            url: url.href,
            environment,
            fetch: async (request) =>
                network.fetch(authorize === undefined ? request : await authorize(request)),
        });
    }

    /** Open connections to stores mounted at URLs under bearer secrets, one per URL and secret. */
    static pool(environment: Environment): (url: string, secret: string) => ObjectConnection {
        const connections = new Map<string, ObjectConnection>();

        return (url, secret) => {
            // reuse the connection of a URL and secret
            const key = JSON.stringify([url, secret]);
            const known = connections.get(key);
            if (known !== undefined) {
                return known;
            }

            // connect to a new one, signing its upgrade and each call with the secret
            const connection = ObjectConnection.open({
                url: ObjectConnection.url(url),
                authorize: async (request) => {
                    const headers = new Headers(request.headers);
                    headers.set("authorization", `Bearer ${secret}`);

                    return new Request(request, { headers });
                },
                environment,
            });
            connections.set(key, connection);

            return connection;
        };
    }

    /** Connect to a scope at its path below an origin, each enclosing home at its own path. */
    static at(
        origin: string,
        scope: string,
        settings: Omit<ObjectConnectionSettings, "scope" | "homes">,
    ): ObjectConnection {
        return ObjectConnection.open({
            ...settings,
            scope,
            url: ObjectConnection.url(`${origin}${ScopePath.of(scope)}`),
            homes: (home) => ObjectConnection.at(origin, home, settings),
        });
    }

    /** Read the connection URL of the store of a package mounted at a URL. */
    static url(mounted: string): string {
        return `${mounted.replace(/^http/u, "ws")}${ObjectStorePath.connect}`;
    }

    /** Report whether a request goes to a store's connection path. */
    static isConnect(request: Request): boolean {
        return new URL(request.url).pathname === ObjectStorePath.connect;
    }

    /** Stream a replica's pages from the store serving the scope. */
    async *stream(
        subscription: sync.Subscription,
        signal: AbortSignal,
    ): AsyncGenerator<ObjectStorePage> {
        yield* await this.#call((store, options) => store.stream(subscription, options), signal);
    }

    /** Record a subscription's moved parameters at the store streaming it. */
    async request(subscription: sync.Subscription): Promise<void> {
        await this.#call((store) => store.request({ subscription }));
    }

    /** Apply pages to a replica at its target's home, as a signing principal or the caller. */
    async apply(
        subscription: sync.Subscription,
        pages: readonly sync.Page[],
        signer?: Signer,
    ): Promise<ApplyResult> {
        // apply through the signer's connection
        if (signer !== undefined) {
            return this.#signing(signer).apply(subscription, pages);
        }

        // apply at the store serving the target, else at the target's home
        const input = { subscription, pages: [...pages] };
        if (subscription.target === this.scope || this.#options.homes === undefined) {
            return this.#call((store) => store.apply(input));
        }

        return this.home(subscription.target).#call((store) => store.apply(input));
    }

    /** Push one home's mutations, reading the replica's watermark after a home commits. */
    async push(home: string, push: Push, signal?: AbortSignal): Promise<PushResult> {
        // push signed mutations as their signer
        const { signer, ...unsigned } = push;
        if (signer !== undefined) {
            return this.#signing(signer).push(home, unsigned, signal);
        }

        // write the mutations with their writer and origin
        const { mutations, writerId, chain, origin, isQueued } = push;
        const input = {
            scope: home,
            mutations: [...mutations],
            isQueued,
            ...(writerId === undefined ? {} : { writerId }),
            ...(origin === undefined ? {} : { origin }),
        };

        // push to the store serving the scope, which forwards replicated rows to their home
        if (home === this.scope || this.#options.homes === undefined) {
            return this.#call((store, options) => store.push(input, options), signal);
        }

        // push to the home, and answer its watermark when the chain lacks the home
        const pushed = await this.home(home).#call(
            (store, options) => store.push(input, options),
            signal,
        );
        if (!chain.includes(home)) {
            return pushed;
        }

        // wait for the replica to reach the home's watermark
        const scope = present(this.scope, "the enclosed scope");
        const homes = [pushed.watermark];
        const watermark = await this.#call(
            (store, options) => store.watermark({ scope, homes }, options),
            signal,
        );

        // answer each outcome with the replica's watermark
        const outcomes = pushed.outcomes.map((entry) =>
            "value" in entry.outcome
                ? { id: entry.id, outcome: { value: entry.outcome.value, watermark } }
                : entry,
        );

        return { outcomes, queued: pushed.queued, watermark };
    }

    /** Answer a reading call at the scope's store, as a signer or the caller. */
    async call(scope: string, call: sync.Call, signer?: Signer): Promise<JsonValue> {
        return signer === undefined
            ? this.#call((store) => store.call({ scope, call }))
            : this.#signing(signer).call(scope, call);
    }

    /** Search a scope at its home. */
    async search(request: SearchRequest, signal?: AbortSignal): Promise<SearchResult> {
        return this.#call((store, options) => store.search(request, options), signal);
    }

    /** Check a permission on an object at its scope's home, with why it holds or fails. */
    async check(request: CheckRequest, signal?: AbortSignal): Promise<Explanation> {
        return this.#call((store, options) => store.check(request, options), signal);
    }

    /** Send an unstored event to an object's readers, as a signing principal or the caller. */
    async broadcast(
        scope: string,
        object: Omit<sync.ObjectReference, "scope">,
        event: JsonValue,
        signer?: Signer,
    ): Promise<void> {
        // send as the signer on its own connection
        if (signer !== undefined) {
            await this.#signing(signer).broadcast(scope, object, event);

            return;
        }

        // send as the caller
        await this.#call((store) => store.broadcast({ scope, object, event }));
    }

    /** Describe the store serving a scope, at the scope's home when elsewhere. */
    async describe(scope: string, signal?: AbortSignal): Promise<StoreDescription> {
        // describe another scope at its home
        if (this.scope !== undefined && scope !== this.scope) {
            return await this.home(scope).describe(scope, signal);
        }

        // describe the store this connection serves
        const described = await this.#call((store, options) => store.describe({}, options), signal);
        if (described.kind === "current") {
            throw new TypeError("store answers a description as current without one asked");
        }

        return described.description;
    }

    /**
     * Read the caller this connection's store verified, which decides every scope it serves.
     *
     * Remotes pick a connection by the scope, and a connection ignores it.
     */
    async caller(_scope: string, signal?: AbortSignal): Promise<Caller> {
        return await this.#call((store, options) => store.caller({}, options), signal);
    }

    /** Read a build's declarations of a kind at the store serving a scope. */
    async declarations(
        scope: string,
        build: Digest,
        kind: Kind["identity"],
        signal?: AbortSignal,
    ): Promise<graph.Declaration[]> {
        // read another scope's declarations at its home
        if (this.scope !== undefined && scope !== this.scope) {
            return await this.home(scope).declarations(scope, build, kind, signal);
        }

        // read them at the store this connection serves
        const { declarations } = await this.#call(
            (store, options) => store.declarations({ build, ...kind }, options),
            signal,
        );

        return declarations;
    }

    /** Describe object types the store knows, every served one when given none. */
    async types(
        scope: string,
        request: ObjectTypeRequest = {},
        signal?: AbortSignal,
    ): Promise<ObjectDescription[]> {
        // ask nothing for an empty list
        if (request.types?.length === 0) {
            return [];
        }

        // describe another scope's types at its home
        if (this.scope !== undefined && scope !== this.scope) {
            return await this.home(scope).types(scope, request, signal);
        }

        // describe them at the store serving the scope
        const { objects } = await this.#call(
            (store, options) => store.types(request, options),
            signal,
        );

        return objects.map((object) => ObjectDescription.parse(object));
    }

    /** Run a routed method by name with JSON input in the follower's scope. */
    async run(object: ObjectType, name: string, input: JsonObject): Promise<JsonValue> {
        const scope = present(this.scope, `the scope '${object.name}.${name}' acts in`);

        return ObjectRemote.run(this, object, name, input, scope, this.#options.environment);
    }

    /** Run calls of routed methods in the follower's scope, each home's changes as one. */
    async runMany(calls: readonly RoutedCall[]): Promise<JsonValue[]> {
        const [first] = calls;
        const scope = present(this.scope, `the scope '${first?.object.name}' acts in`);

        return ObjectRemote.runMany(this, calls, scope, this.#options.environment);
    }

    /** List a type's rows through its list method, page by page up to the query's limit. */
    async list(
        object: ObjectType,
        query: Pick<ObjectQueryInput, "where" | "orderBy" | "limit" | "permission"> &
            Readonly<Record<string, unknown>> = {},
    ): Promise<readonly JsonObject[]> {
        // read pages until the last one or the limit, each continuing from the one before
        const method = LIST_METHOD;
        const input = schema.jsonObject().parse(query);
        const { limit } = query;
        const rows: JsonObject[] = [];
        let cursor: string | null = null;
        do {
            const size = Math.min(MAX_PAGE_LIMIT, (limit ?? Infinity) - rows.length);
            const page = PAGE.parse(
                await this.run(object, method, {
                    ...input,
                    limit: size,
                    ...(cursor === null ? {} : { cursor }),
                }),
            );
            rows.push(...page.items);
            cursor = page.cursor;
        } while (cursor !== null && rows.length < (limit ?? Infinity));

        return rows;
    }

    /** Stream a streaming method's values until it ends or the signal aborts. */
    async *watch(
        object: ObjectType,
        name: string,
        input: JsonObject,
        signal?: AbortSignal,
    ): AsyncGenerator<JsonValue> {
        // refuse a method that does not stream
        if (object.method(name).isStreaming !== true) {
            throw ObjectError.of(
                "READ_INVALID",
                `watch of '${object.name}.${name}' is invalid: must use a replica`,
            );
        }

        // build the call in the connection's scope
        const scope = present(this.scope, `the scope '${object.name}.${name}' watches`);
        const built = object.callFrom(name, input, scope, this.#options.environment);
        if (built.kind !== "query") {
            throw ObjectError.of(
                "METHOD_INVALID",
                `watch of '${object.name}.${name}' is invalid: it changes objects`,
            );
        }
        const read = object.readScope(name, built.call.input);

        // stream its values until aborted
        const json = schema.json();
        const stream = await this.#call(
            (store, options) => store.watch({ scope: read, call: built.call }, options),
            signal,
        );
        for await (const value of stream) {
            yield json.parse(value);
        }
    }

    /** Connect to a scope's home: this connection for its scope, else each enclosing home once. */
    home(home: string): ObjectConnection {
        // call the follower's scope here
        const { homes } = this.#options;
        if (home === this.scope) {
            return this;
        } else if (homes === undefined) {
            throw ObjectError.of(
                "HOME_INVALID",
                `home '${home}' is invalid: unreachable from the follower of '${String(this.scope)}'`,
            );
        }

        // connect to each other scope's home once, calling it as this caller
        const connected = this.#homes.get(home) ?? homes(home);
        this.#homes.set(home, connected);
        const { authorize } = this.#options;

        return connected.#options.authorize === authorize ? connected : connected.as(authorize);
    }

    /** Open the sockets anew at their next calls, as the caller's session is now. */
    async reconnect(): Promise<void> {
        // drop the sockets, then the homes' and signers'
        this.#shared.reconnect("the session changed");
        this.#moved?.reconnect("the session changed");
        for (const connection of [...this.#homes.values(), ...this.#signers.values()]) {
            await connection.reconnect();
        }
    }

    /** Close the sockets and the homes' and signers' connections for good, failing their calls. */
    close(reason: string): void {
        this.#shared.close(reason);
        this.#moved?.close(reason);
        for (const connection of [...this.#homes.values(), ...this.#signers.values()]) {
            connection.close(reason);
        }
    }

    /** Call the store as a scheduler task, and again once a refusal is resolved. */
    async #call<Value>(
        send: (
            store: ProcedureClient<ObjectStoreProcedures>,
            options: { readonly signal?: AbortSignal },
        ) => Promise<Value>,
        signal?: AbortSignal,
    ): Promise<Value> {
        // run the call as a scheduler task
        const { environment, consent } = this.#options;
        const options = signal === undefined ? {} : { signal };
        const until = environment.clock.now() + LASTING_FAILURE_MILLISECONDS;
        const call = async (): Promise<Value> => {
            // wait for the next opening outside the task, as a task has no time of its own
            await this.#socket.wait(signal);
            try {
                return await environment.scheduler.task(
                    async () => await this.#send((store) => send(store, options)),
                );
            } catch (error) {
                // call again after the wait of a store that starts, which did not get the call
                if (!this.#socket.isStarting(error) || environment.clock.now() >= until) {
                    throw error;
                }

                return await call();
            }
        };
        try {
            return await call();
        } catch (error) {
            // call again once the caller resolved the refusal, outside the task
            if (consent !== undefined && (await consent(error))) {
                return await call();
            }

            throw error;
        }
    }

    /** Send a call to the store serving the scope, at its new machine once it moved. */
    async #send<Value>(
        send: (store: ProcedureClient<ObjectStoreProcedures>) => Promise<Value>,
    ): Promise<Value> {
        try {
            return await send(this.store);
        } catch (error) {
            // rethrow anything but a move to a machine this connection can reach
            const moved = CallError.data(error, "MISDIRECTED_REQUEST");
            const { machine } = this.#options;
            if (moved === undefined || !("machine" in moved) || machine === undefined) {
                throw error;
            }

            // open a socket of the scope's own at the machine, leaving the origin's to its other scopes
            const url = machine(moved.machine);
            this.#moved?.close("the scope moved");
            this.#moved = new ObjectConnectionSocket(this.#options, async () => url);

            return await send(this.#moved.client(this.#options.authorize));
        }
    }

    /** Call as a signer over the same socket. */
    #signing(signer: Signer): ObjectConnection {
        // reuse the signer's connection by its key
        const signing = present(this.#options.signing, "the connection's signers");
        const key = Signer.key(signer);
        const connected = this.#signers.get(key) ?? this.as(signing(signer));
        this.#signers.set(key, connected);

        return connected;
    }
}

/** The context of a store call. */
interface CallContext {
    /** The trace headers, such as `traceparent`. */
    readonly trace: Readonly<Record<string, string>>;
    /** Add the caller's credential. */
    readonly authorize: ((request: Request) => Promise<Request>) | undefined;
}

/** One socket to a store, opened at the first call and again at the next after it drops. */
class ObjectConnectionSocket {
    /** The link to the open socket. */
    readonly #callLink: StandardRPCLink<CallContext>;
    /** Whether a socket is open: connecting before the first, then as the last one went. */
    readonly connection = new Observable<ObjectConnectionState>(ObjectConnectionState.connecting);
    /** How the socket opens. */
    readonly #options: ObjectConnectionOptions;
    /** Read where the socket opens at each opening. */
    readonly #locate: () => Promise<string>;
    /** The socket opening or open now, absent before the first call and after a close. */
    #opened: Promise<Opened> | undefined;
    /** Why each closed socket closed, which its follows fail with whenever they read next. */
    readonly #closes = new WeakMap<ClientSocket, Error>();
    /** Parked sockets closed before delivering a frame, safe for one client retry. */
    readonly #slept = new WeakSet<ClientSocket>();
    /** The socket the opening above opened, which alone clears it as it closes. */
    #live: ClientSocket | undefined;
    /** Ends the opening under way once the socket is dropped. */
    #dropping = new AbortController();
    /** The failures since a socket last stayed open. */
    readonly #outage: Outage;
    /** The waits between openings since a socket last stayed open. */
    readonly #backoff: Backoff;
    /** The wait before the next opening, settled once it may open. */
    #pause: Promise<void> = Promise.resolve();
    /** Why the last socket or opening was lost. */
    #loss: unknown;
    /** When the last socket opened, absent before it opens and after its loss. */
    #openedAt: number | undefined;
    /** Ends the wait once the socket closes for good. */
    readonly #closing = new AbortController();
    /** Why the socket closed for good, absent while it serves. */
    #closure: string | undefined;

    /** Prepare a socket opening where located, calling and tracing the procedures through it. */
    constructor(options: ObjectConnectionOptions, locate: () => Promise<string>) {
        // open where located, calling through the link and tracing each call
        this.#options = options;
        this.#locate = locate;
        const { clock, network, random } = options.environment;
        this.#outage = new Outage(clock);
        this.#backoff = new Backoff(OUTAGE_RETRY, clock, network, () => Random.fraction(random));
        this.#callLink = this.#link();
    }

    /** Read the store procedures over the socket as a caller. */
    client(
        authorize: ((request: Request) => Promise<Request>) | undefined,
    ): ProcedureClient<ObjectStoreProcedures> {
        // trace each call and add the caller's credential
        const link = this.#callLink;
        const traced = traceCalls("client", "orpc", this.#options.environment);
        const { telemetry } = this.#options.environment;
        const client = createORPCClient<ProcedureClient<typeof STORE_ROUTER>>({
            call: (path, input, call) =>
                traced(
                    path,
                    () => {
                        // inject the call's span while it is active
                        const trace = new Headers();
                        Telemetry.inject(trace, telemetry);

                        return link.call(path, input, {
                            ...call,
                            context: { trace: Object.fromEntries(trace), authorize },
                        });
                    },
                    { signal: call.signal },
                ),
        });

        return client.store;
    }

    /** Change the connection's state, and log a new status. */
    #change(state: ObjectConnectionState, url: string | undefined): void {
        // take a changed state, logging only a new status
        const previous = this.connection.value;
        if (ObjectConnectionState.equals(previous, state)) {
            return;
        }
        this.connection.set(state);
        if (previous.status === state.status) {
            return;
        }

        // log the state, where and why
        const scope = TelemetryScope.of(
            import.meta.destack.package,
            this.#options.environment.telemetry,
        );
        const attributes = {
            "destack.connection.state": state.status,
            ...(this.#options.scope === undefined ? {} : { "destack.scope": this.#options.scope }),
            ...(url === undefined ? {} : { "url.full": ObjectConnectionSocket.#bare(url) }),
            ...(state.status === "offline"
                ? { "error.type": state.failure.code, "error.message": state.failure.message }
                : {}),
        };

        // log a change, or a failure with a stated wait
        if (state.status !== "offline" || state.failure.retryAfter !== undefined) {
            scope.log.info("destack.connection.changed", attributes);
        }
        // warn of any other failure
        else {
            scope.log.warn("destack.connection.changed", attributes);
        }
    }

    /** Wait before the next opening unless the last socket stayed open or was refused. */
    #pace(error: unknown): void {
        // forget the failures before a socket that stayed open
        const { clock } = this.#options.environment;
        const openedAt = this.#openedAt;
        this.#openedAt = undefined;
        const startingWait = ObjectConnectionSocket.#startingWait(error);
        if (openedAt !== undefined && clock.now() - openedAt >= OUTAGE_RETRY.maximumInterval) {
            this.#outage.reset();
            this.#backoff.reset();
        }
        // wait as long as a starting store states
        else if (startingWait > 0) {
            this.#loss = error;
            this.#rest(clock.sleep(startingWait, this.#closing.signal));
        }
        // wait after any other loss, until the socket closes for good
        else if (openedAt !== undefined || SyncError.is(error, "CONNECTION_UNAVAILABLE")) {
            this.#loss = error;
            this.#backoff.fail();
            this.#rest(this.#backoff.wait(this.#closing.signal));
        }
    }

    /** Pause the openings during a wait, until the socket closes for good. */
    #rest(waiting: Promise<void>): void {
        this.#pause = waiting.catch((reason: unknown) => {
            if (!this.#closing.signal.aborted) {
                throw reason;
            }
        });
    }

    /** Report whether the last opening failed with an error of a store that starts. */
    isStarting(error: unknown): boolean {
        return this.#loss === error && ObjectConnectionSocket.#startingWait(error) > 0;
    }

    /** Wait until the next opening may start, or a call aborts. */
    async wait(signal: AbortSignal | undefined): Promise<void> {
        await (signal === undefined ? this.#pause : abortable(this.#pause, signal));
    }

    /** Count a failure, connecting again until the outage goes on. */
    #lose(error: unknown, url: string | undefined): void {
        // pace the next opening
        this.#pace(error);

        // go offline at once while the link is down, which is no fault
        const offline = ObjectConnectionState.offline(error);
        if (!this.#options.environment.network.isOnline) {
            this.#outage.reset();
            this.#change(offline, url);

            return;
        }

        // go offline at an answer that names no return, or once the outage goes on
        const isLasting = this.#outage.fail();
        const isRefused = ObjectConnectionState.refusal(offline) !== undefined;
        const { retryAfter } = Failure.of(error);
        const isAnswered = !SyncError.is(error, "CONNECTION_UNAVAILABLE");
        const isFinal = isRefused || (isAnswered && retryAfter === undefined);
        const isOffline = isFinal || this.#outage.elapsed >= OUTAGE_WAIT;
        this.#change(isOffline ? offline : ObjectConnectionState.connecting, url);

        // report the outage once it lasts
        if (isLasting) {
            this.#report(Failure.of(error));
        }
    }

    /** Report the outage as an error. */
    #report(failure: Failure): void {
        const scope = TelemetryScope.of(
            import.meta.destack.package,
            this.#options.environment.telemetry,
        );
        scope.captureException(Failure.error(failure), {
            level: "error",
            attributes: {
                ...(this.#options.scope === undefined
                    ? {}
                    : { "destack.scope": this.#options.scope }),
                "destack.connection.failures": this.#outage.failures,
            },
        });
    }

    /** Read a URL without its query. */
    static #bare(url: string): string {
        const parsed = new URL(url);

        return `${parsed.origin}${parsed.pathname}`;
    }

    /** Refuse the connection after a revoked session. */
    #refuse(error: unknown): unknown {
        // pass other failures on
        if (error === undefined || Failure.of(error).reason !== "SESSION_UNAUTHENTICATED") {
            return error;
        }

        // fail the socket's follows
        const refusal = Failure.of(error);
        if (this.#live !== undefined) {
            this.#closes.set(this.#live, Failure.error(refusal, { cause: error }));
        }

        // drop the socket
        this.#drop(refusal.message);
        this.#lose(error, undefined);

        return error;
    }

    /** Close the socket for good, for a reason the other end reads, failing its calls. */
    close(reason: string): void {
        this.#closure = reason;
        this.#closing.abort();
        this.#drop(reason);
    }

    /** Close the socket for a reason the other end reads, opening one anew at the next call. */
    reconnect(reason: string): void {
        // drop the socket and end the wait before the next one
        this.#drop(reason);
        this.#outage.reset();
        this.#backoff.reset();
        this.#backoff.wake();

        // connect again at the next call
        if (this.connection.value.status === "offline") {
            this.#change(ObjectConnectionState.connecting, undefined);
        }
    }

    /** Close the socket open now for a reason the other end reads. */
    #drop(reason: string): void {
        // forget the socket first, as its loss does not count
        const live = this.#live;
        this.#live = undefined;
        this.#opened = undefined;
        this.#dropping.abort(
            ObjectConnectionSocket.#unavailable(`connection is unavailable: closed as '${reason}'`),
        );
        live?.close(WebSocketClosure.normal, reason);
    }

    /** Require the socket open, refusing an opening once it closed for good. */
    #requireOpen(): void {
        // refuse with the reason it closed
        if (this.#closure !== undefined) {
            throw ObjectConnectionSocket.#unavailable(
                `connection is unavailable: closed as '${this.#closure}'`,
            );
        }
    }

    /** Read the socket open now, opening one once the last closed. */
    #opening(): Promise<Opened> {
        // refuse with the last loss during the wait after it
        if (this.#opened === undefined && this.#backoff.isWaiting) {
            return Promise.reject(Failure.error(Failure.of(this.#loss), { cause: this.#loss }));
        }

        // take the socket opening already, else open one, forgetting an open that fails before its socket
        if (this.#opened === undefined) {
            const opening = this.#open();
            this.#opened = opening;
            opening.catch((error: unknown) => {
                // count the failure, unless the socket was dropped meanwhile
                if (this.#opened === opening) {
                    this.#opened = undefined;
                    this.#lose(error, undefined);
                }
            });
        }

        return this.#opened;
    }

    /** Wait for the socket open now, failing with a call's abort once it aborts first. */
    async #waitOpened(signal: AbortSignal | undefined): Promise<Opened> {
        // wait for it
        const opening = this.#opening();
        const opened = await (signal === undefined ? opening : abortable(opening, signal));

        // check a silent socket first, as a call sent into a dead one is lost
        if (await opened.probe.isAnswering(signal)) {
            return opened;
        }

        return await this.#waitOpened(signal);
    }

    /** Open a socket, ending the opening without an answer or as the network changes. */
    async #open(): Promise<Opened> {
        // begin the outage with the first opening, unless one goes on
        this.#requireOpen();
        this.#outage.begin();
        const dropping = new AbortController();
        this.#dropping = dropping;
        const silent = ObjectConnectionSocket.#unavailable(
            "connection is unavailable: the store does not answer",
        );

        // open anew once the network returned, as earlier packets may be lost
        const { clock, network } = this.#options.environment;
        const settled = new AbortController();
        const { signal } = settled;
        const watching = [
            runAfter(network.online(signal), signal, () => this.reconnect("the network returned")),
            runAfter(network.offline(signal), signal, () =>
                dropping.abort(
                    ObjectConnectionSocket.#unavailable(
                        "connection is unavailable: the network is down",
                    ),
                ),
            ),
            // go offline once the outage goes on, as starting if the last answer said so
            runAfter(clock.sleep(OUTAGE_WAIT - this.#outage.elapsed, signal), signal, () => {
                const reason = this.isStarting(this.#loss) ? this.#loss : silent;
                if (!ObjectConnectionState.isOffline(this.connection.value)) {
                    this.#change(ObjectConnectionState.offline(reason), undefined);
                }
            }),
            // end the opening past the time after which an outage lasts
            runAfter(clock.sleep(LASTING_FAILURE_MILLISECONDS, signal), signal, () =>
                dropping.abort(silent),
            ),
        ];
        try {
            return await this.#attempt(dropping.signal);
        } finally {
            settled.abort();
            await Promise.all(watching);
        }
    }

    /** Open one socket with a fresh credential, settling once it opens or the attempt ends. */
    async #attempt(signal: AbortSignal): Promise<Opened> {
        // open where the store is now, offering its protocol and the caller's bearer token
        const { environment } = this.#options;
        const locating = abortable(this.#locate(), signal);
        const located = await locating.catch((error: unknown) => {
            // read a question lost on the network as a lost connection
            if (NetworkError.is(error, "FETCH_UNAVAILABLE")) {
                throw SyncError.of(
                    "CONNECTION_UNAVAILABLE",
                    "connection is unavailable: the store's address did not arrive",
                    { cause: error },
                );
            }
            throw error;
        });
        const signing = ObjectConnectionSocket.#credential(located, this.#options.authorize);
        const credential = await abortable(signing, signal).catch((error: unknown) => {
            signal.throwIfAborted();

            // read an exchange that failed without a refusal, such as over a lost network, as a lost connection
            if (!Failure.isRefusal(error)) {
                // keep the wait the exchange stated, such as a starting server's
                const failure = Failure.of(error);
                const { retryAfter } = failure;
                throw SyncError.of(
                    "CONNECTION_UNAVAILABLE",
                    `connection is unavailable: the credential for '${located}' did not arrive: ${failure.message}`,
                    { cause: error, ...(retryAfter === undefined ? {} : { retryAfter }) },
                );
            }
            throw error;
        });
        const token = Bearer.token(credential["authorization"] ?? null);
        const formats: readonly string[] = STORE_FORMAT.protocols;
        const protocols = [
            ...formats,
            REFUSAL_PROTOCOL,
            ...(token === undefined ? [] : [BearerProtocol.write(token)]),
        ];
        const { network = environment.network } = this.#options;
        const socket = network.websocket(located, protocols);
        this.#live = socket;

        // number the calls, failing them as lost once the socket closes, and open anew at the next call
        const peer = new ClientPeer((message) =>
            socket.send(ObjectConnectionSocket.#text(message)),
        );
        let isOpened = false;
        let refused: CallError<string, unknown> | undefined;
        const closing = new AbortController();
        const lose = (lost: Error, isSlept = false): void => {
            // fail the socket's calls and follows
            closing.abort();
            this.#closes.set(socket, lost);
            peer.close({ reason: lost });
            if (this.#live !== socket) {
                return;
            }
            this.#live = undefined;

            // count the loss of an open socket, skipping backoff on a parked sleep wake
            if (isOpened) {
                this.#opened = undefined;
                if (!isSlept) {
                    this.#lose(lost, located);
                }
            }
        };

        // lose it at once without an answer or the network, as a dead network delays the close event
        const abandon = (reason: string): void => {
            const closed = { code: WebSocketClosure.abnormal, reason };
            lose(ObjectConnectionSocket.#lost(located, closed));
            socket.close(WebSocketClosure.normal, reason);
        };
        const probe = new SocketProbe({
            clock: environment.clock,
            heartbeat: HEARTBEAT_MILLISECONDS,
            ping: () => socket.send(CONNECTION_PING),
            lose: abandon,
            closing: closing.signal,
        });
        socket.addEventListener("message", (event) => {
            // ignore the frames of a lost socket
            if (closing.signal.aborted) {
                return;
            }

            // read a refused socket's one frame as its refusal
            const frame = String(event.data);
            if (!formats.includes(socket.protocol)) {
                refused = ObjectConnectionSocket.#refused(frame);

                return;
            }

            // go online at the first answer
            if (this.#live === socket) {
                this.#change(ObjectConnectionState.online, located);
            }

            // hand any frame but a probe's answer to the peer
            probe.hear();
            if (frame !== CONNECTION_PONG) {
                peer.message(frame).catch(reportError);
            }
        });

        // probe the socket while it is open, and lose it with the network
        socket.addEventListener(
            "open",
            () => {
                // probe only a socket that speaks the store's protocol
                if (!formats.includes(socket.protocol)) {
                    return;
                }
                probe.run().catch(reportError);
                runAfter(environment.network.offline(closing.signal), closing.signal, () =>
                    abandon("the network is down"),
                ).catch(reportError);
            },
            { once: true },
        );
        socket.addEventListener("close", (event) => {
            // record every close, including one before the socket opened
            TelemetryScope.of(import.meta.destack.package, environment.telemetry).log.info(
                "destack.connection.closed",
                {
                    "url.full": ObjectConnectionSocket.#bare(located),
                    "destack.websocket.close.code": event.code,
                    "destack.websocket.close.reason": event.reason,
                },
            );

            // mark sockets the host closed while parked so one retry runs safely
            const isSlept =
                event.code === WebSocketClosure.restart && event.reason === SLEEP_RESTART_REASON;
            if (isSlept) {
                this.#slept.add(socket);
            }

            // lose the socket unless a probe lost it before
            if (!closing.signal.aborted) {
                lose(
                    refused ??
                        this.#closes.get(socket) ??
                        ObjectConnectionSocket.#lost(located, event),
                    isSlept,
                );
            }
        });

        // settle once the socket opens speaking the store's protocol, failing with its refusal or loss once it closes first
        const opening = new Promise<Opened>((resolve, reject) => {
            socket.addEventListener(
                "open",
                () => {
                    if (formats.includes(socket.protocol)) {
                        isOpened = true;
                        this.#loss = undefined;
                        this.#openedAt = environment.clock.now();
                        resolve({ url: located, socket, peer, probe });
                    }
                },
                { once: true },
            );
            socket.addEventListener(
                "close",
                (event) => reject(refused ?? ObjectConnectionSocket.#lost(located, event)),
                { once: true },
            );
        });

        // close the socket of an attempt that ends before it opens
        return await abortable(opening, signal).catch((error: unknown) => {
            if (signal.aborted) {
                abandon("the opening ended");
            }
            throw error;
        });
    }

    /** Send a push to the store in a request of its own, answered as the socket answers it. */
    async #post(url: string, request: StandardRequest): Promise<StandardLazyResponse> {
        // address the store below the socket's mount, with the call's own headers
        const address = storeAddress(url, ObjectStorePath.push);
        const headers = new Headers({ "content-type": "application/json" });
        for (const [name, value] of Object.entries(request.headers)) {
            if (value !== undefined) {
                headers.set(name, String(value));
            }
        }

        // send it, reading a failed request as a lost connection
        const { environment, network = environment.network } = this.#options;
        const sent = new Request(address.href, {
            method: "POST",
            headers,
            body: JSON.stringify(request.body),
            ...(request.signal === undefined ? {} : { signal: request.signal }),
        });
        const response = await network.fetch(sent).catch((error: unknown) => {
            if (NetworkError.is(error, "FETCH_UNAVAILABLE")) {
                throw SyncError.of(
                    "CONNECTION_UNAVAILABLE",
                    "connection is unavailable: the push did not arrive",
                    { cause: error },
                );
            }
            throw error;
        });

        // read the procedure's answer, or the refusal of a gateway before it
        const text = await response.text();
        const answer = JsonValue.parse(text) ?? text;
        const isAnswered = typeof answer === "object" && answer !== null && "json" in answer;

        return {
            status: response.status,
            headers: Object.fromEntries(response.headers),
            body: () => Promise.resolve(isAnswered ? answer : { json: answer }),
        };
    }

    /** Send calls through the open socket with the release and edition each procedure speaks. */
    #link(): StandardRPCLink<CallContext> {
        // read failures with their reason and domain, which oRPC's own decoding drops
        const serializer = new StandardRPCSerializer(new StandardRPCJsonSerializer());
        const sender: StandardLinkClient<CallContext> = {
            call: async (request) => {
                // send once, retrying once when a parked socket closed before delivery
                const send = async (canRetry: boolean): Promise<StandardLazyResponse> => {
                    // open or reuse the socket
                    const { url, socket, peer } = await this.#waitOpened(request.signal);
                    if (socket.readyState !== OPEN) {
                        // retry once when the socket closed while parked
                        if (
                            canRetry &&
                            this.#slept.has(socket) &&
                            request.signal?.aborted !== true
                        ) {
                            return await send(false);
                        }
                        const closing = SyncError.of(
                            "CONNECTION_UNAVAILABLE",
                            `connection is unavailable: the socket to '${url}' is closing`,
                        );
                        throw this.#closes.get(socket) ?? closing;
                    }

                    // send a push too long for a message in a request of its own
                    const isLong =
                        request.url.pathname === ObjectStorePath.push &&
                        JsonValue.bytes(request.body) > PAGE_BYTES;
                    if (isLong) {
                        return await this.#post(url, request);
                    }

                    // fail with the socket's loss when it closes during the call
                    try {
                        const response = await peer.request(request);

                        return { ...response, body: () => Promise.resolve(response.body) };
                    } catch (error: unknown) {
                        if (
                            canRetry &&
                            this.#slept.has(socket) &&
                            request.signal?.aborted !== true
                        ) {
                            return await send(false);
                        }
                        const lost = this.#closes.get(socket);
                        const isLost = lost !== undefined && request.signal?.aborted !== true;
                        throw isLost ? lost : error;
                    }
                };

                return await send(true);
            },
        };
        const headersOf = procedureHeaders(STORE_ROUTER);

        return new StandardRPCLink(sender, {
            url: "http://orpc",
            headers: async (options, path) => {
                // send the release, edition, required watermarks, token and trace, as each HTTP call did
                const { bookmark } = this.#options;
                const isBookmarked = bookmark !== undefined && bookmark.watermarks.length > 0;
                const { url } = await this.#waitOpened(options.signal);
                const credential = await ObjectConnectionSocket.#credential(
                    url,
                    options.context.authorize,
                );

                return {
                    ...headersOf(path),
                    ...(isBookmarked ? { [BOOKMARK_HEADER]: bookmark.format() } : {}),
                    ...credential,
                    ...options.context.trace,
                };
            },
            clientInterceptors: [
                async (call) => {
                    // observe the answer's watermarks
                    const response = await call.next();
                    const observed = response.headers[BOOKMARK_HEADER];
                    const { bookmark } = this.#options;
                    if (bookmark !== undefined && typeof observed === "string") {
                        for (const watermark of Bookmark.parse(observed).watermarks) {
                            bookmark.observe(watermark);
                        }
                    }

                    // pass on an answer
                    if (!isORPCErrorStatus(response.status)) {
                        return response;
                    }

                    // read a refusal as its call error, else fail with the path and the answer
                    const body: unknown = await response.body();
                    const refused = CallError.fromJson(serializer.deserialize(body));
                    const message = `call '${call.path.join("/")}' failed: HTTP ${response.status} ${JSON.stringify(body)}`;
                    throw (
                        refused ?? new ORPCError("INTERNAL_SERVER_ERROR", { message, data: body })
                    );
                },
            ],
            interceptors: [
                async (call) => {
                    // read a stream's failure as its call error, or as its own abort or its socket's close
                    const output: unknown = await call.next().catch((error: unknown) => {
                        throw this.#refuse(error);
                    });
                    const socket = this.#live;
                    const { signal } = call;
                    const ended = (): unknown => {
                        // end with the stream's own abort, else with its socket's close
                        if (signal?.aborted === true) {
                            const reason: unknown = signal.reason;

                            return reason;
                        }

                        return socket === undefined ? undefined : this.#closes.get(socket);
                    };

                    return ObjectConnectionSocket.#readStreamed(
                        output,
                        serializer,
                        ended,
                        (error) => this.#refuse(error),
                    );
                },
            ],
        });
    }

    /** Read where the socket opens. */
    locate(): Promise<string> {
        return this.#locate();
    }

    /** Read the headers a caller's credential signs. */
    static async #credential(
        url: string,
        authorize: ((request: Request) => Promise<Request>) | undefined,
    ): Promise<Record<string, string>> {
        // sign a blank request to read only the credential headers
        const authorized =
            authorize === undefined
                ? undefined
                : await authorize(new Request(url.replace(/^ws/u, "http")));

        return Object.fromEntries(authorized?.headers ?? []);
    }

    /** Read a stream's failures with their reason and domain, or its abort or socket's close. */
    static #readStreamed(
        output: unknown,
        serializer: StandardRPCSerializer,
        ended: () => unknown,
        refuse: (error: unknown) => unknown,
    ): unknown {
        return isAsyncIteratorObject(output)
            ? mapEventIterator(output, {
                  value: async (value: unknown) => value,
                  error: async (error: unknown) => {
                      // read the failure from the event it arrived in, as oRPC read it or left it
                      const cause = error instanceof ORPCError ? error.cause : undefined;
                      const refused =
                          CallError.fromEvent(error) ??
                          (cause instanceof ErrorEvent
                              ? CallError.fromJson(serializer.deserialize(cause.data))
                              : undefined);

                      return refuse(ended() ?? refused ?? error);
                  },
              })
            : output;
    }

    /** Send a peer's message as a text frame. */
    static #text(message: string | ArrayBufferLike | Uint8Array): string {
        return typeof message === "string"
            ? message
            : new TextDecoder().decode(
                  message instanceof Uint8Array ? message : new Uint8Array(message),
              );
    }

    /** Read the refusal a refused socket states in its one frame. */
    static #refused(frame: string): CallError<string, unknown> {
        const refused = CallError.fromJson(JSON.parse(frame));
        if (refused === undefined) {
            throw new TypeError("a refused socket states its refusal as a call error's body");
        }

        return refused;
    }

    /** Read the wait a starting store states, 0 for a draining one and any other error. */
    static #startingWait(error: unknown): number {
        const { code, retryAfter = 0 } = Failure.of(error);
        const isAnswered = !SyncError.is(error, "CONNECTION_UNAVAILABLE");

        return isAnswered && code === "SERVICE_UNAVAILABLE" ? retryAfter : 0;
    }

    /** Refuse the connection as unavailable with a message, for its caller to resume. */
    static #unavailable(message: string): Error {
        return SyncError.of("CONNECTION_UNAVAILABLE", message);
    }

    /** Fail a call or follow whose socket closed, for its caller to resume. */
    static #lost(url: string, closed: Pick<CloseEvent, "code" | "reason">): Error {
        // refuse a message the way there does not take, which another attempt repeats
        const { code, reason } = closed;
        if (code === WebSocketClosure.messageTooBig) {
            return SyncError.of(
                "MESSAGE_INVALID",
                `message is invalid: the socket to '${url}' closed: '${reason}'`,
            );
        }

        // state the close and its reason
        const message =
            reason === ""
                ? `connection is unavailable: the socket to '${url}' closed with '${code}'`
                : `connection is unavailable: the socket to '${url}' closed with '${code}': '${reason}'`;

        // resume at once after a planned close
        const isPlanned = WebSocketClosure.isPlanned(code);

        return SyncError.of("CONNECTION_UNAVAILABLE", message, isPlanned ? { retryAfter: 0 } : {});
    }
}

/** Read the address of a path of a store from its connection's URL, by default of its mount. */
function storeAddress(url: string, path = ""): URL {
    const address = new URL(url.replace(/^ws/u, "http"));
    address.pathname = `${address.pathname.slice(0, -ObjectStorePath.connect.length)}${path}`;

    return address;
}
