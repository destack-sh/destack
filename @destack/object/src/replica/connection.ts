import { ObjectStorePath } from "../declare/store.ts";
import { ScopePath } from "../declare/mount.ts";
import { TelemetryScope } from "@destack/telemetry";
import type * as sync from "@destack/sync";
import { Failure } from "@destack/error";
import { Subject, SyncError } from "@destack/sync";
import { Bearer } from "@destack/access/token";
import {
    type Digest,
    type Identifier,
    type JsonObject,
    type JsonValue,
    present,
    schema,
    Format,
} from "@destack/schema";
import {
    abortable,
    BearerProtocol,
    type ClientSocket,
    type Environment,
    REFUSAL_PROTOCOL,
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
import { ObjectConnectionState, ObjectRemote, type Push, type Signer } from "./remote.ts";
import { Observable } from "../client/observable.ts";
import {
    type ObjectQueryInput,
    type PushResult,
    type ApplyResult,
    objectStoreProcedures,
    type StoreDescription,
    type ObjectStoreProcedures,
} from "./replica.ts";
import type { graph, Kind } from "@destack/package";
import { ObjectFileClient } from "../file/client.ts";
import type { EncodedSearchResult } from "../client/search.ts";
import type { EncodedBacklinks, EncodedDisclosure } from "../client/disclosure.ts";

/** The format of a store's connection, offered and selected as a WebSocket subprotocol. */
export const STORE_FORMAT = new Format("@destack/object", "store", { current: 4, oldest: 4 });

/** The text frame a client probes its socket's liveness with, which the server's host answers. */
export const CONNECTION_PING = "ping";

/** The text frame the server's host answers a liveness probe with. */
export const CONNECTION_PONG = "pong";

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
    /** Open a WebSocket, the environment's network by default. */
    readonly websocket?: (url: string, protocols: readonly string[]) => ClientSocket;
    /** Read the connection URL of the machine serving a moved scope, absent to follow no moves. */
    readonly machine?: (machine: Identifier<"machine">) => string;
    /** Open the connection of an enclosing scope's home whose rows the follower changes. */
    readonly homes?: (scope: string) => ObjectConnection;
    /** Open a connection as a signing principal, absent for a follower that signs as none. */
    readonly signing?: (signer: Signer) => ObjectConnection;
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
    /** The connections of enclosing scopes' homes, by scope. */
    readonly #homes = new Map<string, ObjectConnection>();
    /** The connections signing as a principal, by its key. */
    readonly #signers = new Map<string, ObjectConnection>();

    /** Connect a scope over a socket, requiring the scope for a connection with enclosing homes. */
    private constructor(
        scope: string | undefined,
        options: ObjectConnectionOptions,
        socket: ObjectConnectionSocket,
    ) {
        // take the scope, its options and the shared socket, refusing enclosing homes without a scope
        this.scope = scope;
        this.#options = options;
        this.#shared = socket;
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

    /** The store procedures over the socket. */
    get store(): ProcedureClient<ObjectStoreProcedures> {
        return this.#socket.store;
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
        const { authorize, environment } = this.#options;
        const url = new URL((await this.#socket.locate()).replace(/^ws/u, "http"));
        url.pathname = url.pathname.slice(0, -ObjectStorePath.connect.length);

        return new ObjectFileClient({
            url: url.href,
            environment,
            fetch: async (request) =>
                environment.network.fetch(
                    authorize === undefined ? request : await authorize(request),
                ),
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
    async *stream(subscription: sync.Subscription, signal: AbortSignal): AsyncGenerator<sync.Page> {
        yield* await this.#call((store) => store.stream(subscription, { signal }));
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
            return this.#signed(signer).apply(subscription, pages);
        }

        // apply at the store serving the target, else at the target's home
        const input = { subscription, pages: [...pages] };
        if (subscription.target === this.scope || this.#options.homes === undefined) {
            return this.#call((store) => store.apply(input));
        }

        return this.home(subscription.target).store.apply(input);
    }

    /** Push one home's mutations, reading the replica's watermark after a home commits. */
    async push(home: string, push: Push, signal?: AbortSignal): Promise<PushResult> {
        // push signed mutations as their signer
        const { mutations, writerId, chain, signer, origin } = push;
        const options = signal === undefined ? {} : { signal };
        const input = {
            scope: home,
            mutations: [...mutations],
            ...(writerId === undefined ? {} : { writerId }),
            ...(origin === undefined ? {} : { origin }),
        };
        if (signer !== undefined) {
            return this.#signed(signer).store.push(input, options);
        }

        // push to the store serving the scope, which forwards replicated rows to their home
        if (home === this.scope || this.#options.homes === undefined) {
            return this.#call((store) => store.push(input, options));
        }

        // push to the home, and answer its watermark when the chain lacks the home
        const pushed = await this.home(home).store.push(input, options);
        if (!chain.includes(home)) {
            return pushed;
        }

        // read the replica's watermark once it has the home's commit
        const scope = present(this.scope, "the enclosed scope");
        const homes = [pushed.watermark];
        const watermark = await this.#call((store) => store.watermark({ scope, homes }, options));

        return { outcomes: pushed.outcomes, queued: pushed.queued, watermark };
    }

    /** Answer a reading call at the scope's store, as a signer or the caller. */
    async call(scope: string, call: sync.Call, signer?: Signer): Promise<JsonValue> {
        return signer === undefined
            ? this.#call((store) => store.call({ scope, call }))
            : this.#signed(signer).store.call({ scope, call });
    }

    /** Search indexed objects in a scope at the store. */
    async searchStore(
        input: {
            readonly scope: string;
            readonly text: string;
            readonly types?: readonly sync.ObjectTypeReference[];
            readonly limit: number;
            readonly typos?: "correct" | "keep";
            readonly creator?: string;
            readonly parent?: string;
            readonly updatedAfter?: number;
            readonly updatedBefore?: number;
            readonly includeArchived?: boolean;
            readonly includeDeleted?: boolean;
            readonly facets?: boolean;
        },
        signal?: AbortSignal,
    ): Promise<EncodedSearchResult> {
        return this.#call((store) =>
            store.search(
                {
                    scope: input.scope,
                    text: input.text,
                    limit: input.limit,
                    ...(input.types === undefined ? {} : { types: [...input.types] }),
                    ...(input.typos === undefined ? {} : { typos: input.typos }),
                    ...(input.creator === undefined ? {} : { creator: input.creator }),
                    ...(input.parent === undefined ? {} : { parent: input.parent }),
                    ...(input.updatedAfter === undefined
                        ? {}
                        : { updatedAfter: input.updatedAfter }),
                    ...(input.updatedBefore === undefined
                        ? {}
                        : { updatedBefore: input.updatedBefore }),
                    ...(input.includeArchived === undefined
                        ? {}
                        : { includeArchived: input.includeArchived }),
                    ...(input.includeDeleted === undefined
                        ? {}
                        : { includeDeleted: input.includeDeleted }),
                    ...(input.facets === undefined ? {} : { facets: input.facets }),
                },
                signal === undefined ? {} : { signal },
            ),
        );
    }

    /** Disclose objects of a scope at the store: whole where read, else their presentation. */
    async discloseStore(
        scope: string,
        references: readonly sync.ObjectReference[],
        signal?: AbortSignal,
    ): Promise<readonly EncodedDisclosure[]> {
        return this.#call((store) =>
            store.disclose(
                { scope, references: [...references] },
                signal === undefined ? {} : { signal },
            ),
        );
    }

    /** Read the objects that link to or mention an object of a scope, at the store. */
    async backlinksStore(
        scope: string,
        target: sync.ObjectReference,
        signal?: AbortSignal,
    ): Promise<EncodedBacklinks> {
        return this.#call((store) =>
            store.backlinks({ scope, target }, signal === undefined ? {} : { signal }),
        );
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
            await this.#signed(signer).store.broadcast({ scope, object, event });

            return;
        }

        // send as the caller
        await this.#call((store) => store.broadcast({ scope, object, event }));
    }

    /** Describe the store serving the scope: its packages with their builds. */
    async describe(signal?: AbortSignal): Promise<StoreDescription> {
        const described = await this.#call((store) =>
            store.describe({}, signal === undefined ? {} : { signal }),
        );
        if (described.kind === "current") {
            throw new TypeError("store answers a description as current without one asked");
        }

        return described.description;
    }

    /** Read a build's declarations of a kind at the store serving the scope. */
    async declarations(
        build: Digest,
        kind: Kind["identity"],
        signal?: AbortSignal,
    ): Promise<graph.Declaration[]> {
        const { declarations } = await this.#call((store) =>
            store.declarations({ build, ...kind }, signal === undefined ? {} : { signal }),
        );

        return declarations;
    }

    /** Describe object types the store knows, every served one when given none. */
    async types(
        types?: readonly sync.ObjectTypeReference[],
        signal?: AbortSignal,
    ): Promise<ObjectDescription[]> {
        // ask nothing for an empty list
        if (types?.length === 0) {
            return [];
        }

        // describe them at the store serving the scope
        const { objects } = await this.#call((store) =>
            store.types(
                types === undefined ? {} : { types: [...types] },
                signal === undefined ? {} : { signal },
            ),
        );

        return objects.map((object) => ObjectDescription.parse(object));
    }

    /** Run a routed method by name with JSON input in the follower's scope. */
    async run(object: ObjectType, name: string, input: JsonObject): Promise<JsonValue> {
        const scope = present(this.scope, `the scope '${object.name}.${name}' acts in`);

        return ObjectRemote.run(this, object, name, input, scope, this.#options.environment);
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

    /** Stream a call's values until aborted, a list's across the home's ends of its stream. */
    async *watch(
        object: ObjectType,
        name: string,
        input: JsonObject,
        signal?: AbortSignal,
    ): AsyncGenerator<JsonValue> {
        // refuse a call that changes objects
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
        const isList = object.method(name).kind === "list";
        const watching = new AbortController();
        const stop =
            signal === undefined ? watching.signal : AbortSignal.any([signal, watching.signal]);
        const json = schema.json();

        // watch a list anew each time the home ends its stream, as on a lapsed credential or a drain
        let last: unknown;
        let isWatching = true;
        try {
            while (isWatching) {
                const isRestart = last !== undefined;
                const stream = await this.#call((store) =>
                    store.watch({ scope: read, call: built.call }, { signal: stop }),
                );
                let isFirst = true;
                for await (const value of stream) {
                    // skip the first page of a new watch when it repeats the last one
                    const isRepeat =
                        isFirst && isRestart && JSON.stringify(value) === JSON.stringify(last);
                    isFirst = false;
                    last = value;
                    if (signal?.aborted === true) {
                        return;
                    } else if (!isRepeat) {
                        yield json.parse(value);
                    }
                }
                isWatching = isList && signal?.aborted !== true;
            }
        } finally {
            watching.abort();
        }
    }

    /** Connect to a scope's home: this connection for its scope, else each enclosing home once. */
    home(home: string): ObjectConnection {
        // call the follower's scope here, refusing another scope without homes
        const { homes } = this.#options;
        if (home === this.scope) {
            return this;
        } else if (homes === undefined) {
            throw ObjectError.of(
                "HOME_INVALID",
                `home '${home}' is invalid: unreachable from the follower of '${String(this.scope)}'`,
            );
        }

        // connect to each other scope's home once
        const connected = this.#homes.get(home) ?? homes(home);
        this.#homes.set(home, connected);

        return connected;
    }

    /** Open the sockets anew at their next calls, as the caller's session is now. */
    async reconnect(): Promise<void> {
        this.close("the session changed");
    }

    /** Close the sockets and the homes' and signers' connections, failing their calls as lost. */
    close(reason: string): void {
        this.#shared.close(reason);
        this.#moved?.close(reason);
        for (const connection of [...this.#homes.values(), ...this.#signers.values()]) {
            connection.close(reason);
        }
    }

    /** Call the store as a scheduler task, and again once a refusal is resolved. */
    async #call<Value>(
        send: (store: ProcedureClient<ObjectStoreProcedures>) => Promise<Value>,
    ): Promise<Value> {
        // run the call as a scheduler task
        const { environment, consent } = this.#options;
        const call = () => environment.scheduler.task(async () => await this.#send(send));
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
            return await send(this.#socket.store);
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

            return await send(this.#moved.store);
        }
    }

    /** Connect as a signing principal once, refusing a follower that signs as none. */
    #signed(signer: Signer): ObjectConnection {
        // reuse the signer's connection, else open one, by its subject, actors and grants
        const signing = present(this.#options.signing, "the connection's signing connections");
        const key = JSON.stringify([
            Subject.key(signer.subject),
            signer.actors.map((actor) => Subject.key(actor)),
            [...signer.grants],
        ]);
        const connected = this.#signers.get(key) ?? signing(signer);
        this.#signers.set(key, connected);

        return connected;
    }
}

/** The trace headers of a store call's span. */
interface CallTrace {
    /** The headers, such as `traceparent`. */
    readonly trace: Readonly<Record<string, string>>;
}

/** One socket to a store, opened at the first call and again at the next after it drops. */
class ObjectConnectionSocket {
    /** The store procedures over the socket. */
    readonly store: ProcedureClient<ObjectStoreProcedures>;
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
    /** The socket the opening above opened, which alone clears it as it closes. */
    #live: ClientSocket | undefined;

    /** Prepare a socket opening where located, calling and tracing the procedures through it. */
    constructor(options: ObjectConnectionOptions, locate: () => Promise<string>) {
        // open where located, calling through the link and tracing each call
        this.#options = options;
        this.#locate = locate;
        const link = this.#link();
        const traced = traceCalls("client", "orpc", options.environment);
        const { telemetry } = options.environment;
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
                            context: { trace: Object.fromEntries(trace) },
                        });
                    },
                    { signal: call.signal },
                ),
        });
        this.store = client.store;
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

    /** Read a URL without its query. */
    static #bare(url: string): string {
        const parsed = new URL(url);

        return `${parsed.origin}${parsed.pathname}`;
    }

    /** Close the socket for a reason the other end reads, failing its calls and follows as lost. */
    close(reason: string): void {
        this.#live?.close(WebSocketClosure.normal, reason);
        this.#live = undefined;
        this.#opened = undefined;
    }

    /** Read the socket open now, opening one once the last closed. */
    #opening(): Promise<Opened> {
        // take the socket opening already, else open one, forgetting an open that fails before its socket
        if (this.#opened === undefined) {
            const opening = this.#open();
            this.#opened = opening;
            opening.then(
                (opened) => this.#change(ObjectConnectionState.online, opened.url),
                (error: unknown) => {
                    this.#change(ObjectConnectionState.offline(error), undefined);
                    if (this.#opened === opening) {
                        this.#opened = undefined;
                    }
                },
            );
        }

        return this.#opened;
    }

    /** Wait for the socket open now, failing with a call's abort once it aborts first. */
    #waitOpened(signal: AbortSignal | undefined): Promise<Opened> {
        const opening = this.#opening();

        return signal === undefined ? opening : abortable(opening, signal);
    }

    /** Open a socket with a fresh credential, settling once it opens. */
    async #open(): Promise<Opened> {
        // open where the store is now, offering its protocol and the caller's bearer token
        const { environment } = this.#options;
        const located = await this.#locate();
        const token = await this.#token(located).catch((error: unknown) => {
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
        const protocols = [
            STORE_FORMAT.token,
            REFUSAL_PROTOCOL,
            ...(token === undefined ? [] : [BearerProtocol.write(token)]),
        ];
        const websocket =
            this.#options.websocket ??
            ((url: string, offered: readonly string[]) =>
                environment.network.websocket(url, offered));
        const socket = websocket(located, protocols);
        this.#live = socket;

        // number the calls, failing them as lost once the socket closes, and open anew at the next call
        const peer = new ClientPeer((message) =>
            socket.send(ObjectConnectionSocket.#text(message)),
        );
        let isAnswered = true;
        let refused: CallError<string, unknown> | undefined;
        socket.addEventListener("message", (event) => {
            // read a refused socket's one frame as its refusal, take a liveness answer, and hand any other frame to the peer
            const frame = String(event.data);
            if (socket.protocol !== STORE_FORMAT.token) {
                refused = ObjectConnectionSocket.#refused(frame);
            } else if (frame === CONNECTION_PONG) {
                isAnswered = true;
            } else {
                peer.message(frame).catch(reportError);
            }
        });

        // probe the socket while it is open, closing it once a probe goes unanswered
        const closing = new AbortController();
        socket.addEventListener("close", () => closing.abort(), { once: true });
        socket.addEventListener(
            "open",
            () => {
                // probe only a socket that speaks the store's protocol
                if (socket.protocol !== STORE_FORMAT.token) {
                    return;
                }
                void (async () => {
                    while (!closing.signal.aborted) {
                        await environment.clock.sleep(HEARTBEAT_MILLISECONDS, closing.signal);
                        if (!isAnswered) {
                            socket.close(WebSocketClosure.goingAway, "liveness probe unanswered");

                            return;
                        }
                        isAnswered = false;
                        socket.send(CONNECTION_PING);
                    }
                })().catch((error: unknown) => {
                    // end quietly on the close's own abort, failing loudly on anything else
                    if (!closing.signal.aborted) {
                        throw error;
                    }
                });
            },
            { once: true },
        );
        socket.addEventListener("close", (event) => {
            // record every close, including one before the socket opened
            TelemetryScope.of(import.meta.destack.package, environment.telemetry).log.info(
                "destack.connection.closed",
                {
                    "url.full": ObjectConnectionSocket.#bare(located),
                    "websocket.close.code": event.code,
                    "websocket.close.reason": event.reason,
                },
            );

            // fail the socket's calls and follows with its refusal or why it closed, and open anew at the next call
            const lost = refused ?? ObjectConnectionSocket.#lost(located, event);
            this.#closes.set(socket, lost);
            peer.close({ reason: lost });
            if (this.#live === socket) {
                this.#live = undefined;
                this.#opened = undefined;
                this.#change(ObjectConnectionState.offline(lost), located);
            }
        });

        // settle once the socket opens speaking the store's protocol, failing with its refusal or loss once it closes first
        return new Promise<Opened>((resolve, reject) => {
            socket.addEventListener(
                "open",
                () => {
                    if (socket.protocol === STORE_FORMAT.token) {
                        resolve({ url: located, socket, peer });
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
    }

    /** Send calls through the open socket with the release and edition each procedure speaks. */
    #link(): StandardRPCLink<CallTrace> {
        // read failures with their reason and domain, which oRPC's own decoding drops
        const serializer = new StandardRPCSerializer(new StandardRPCJsonSerializer());
        const sender: StandardLinkClient<CallTrace> = {
            call: async (request) => {
                // send through the socket open now, refusing one that closes or a call aborted first
                const { url, socket, peer } = await this.#waitOpened(request.signal);
                if (socket.readyState !== OPEN) {
                    throw SyncError.of(
                        "CONNECTION_UNAVAILABLE",
                        `connection is unavailable: the socket to '${url}' is closing`,
                    );
                }
                const response = await peer.request(request);

                return { ...response, body: () => Promise.resolve(response.body) };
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
                const token = await this.#token(url);

                return {
                    ...headersOf(path),
                    ...(isBookmarked ? { [BOOKMARK_HEADER]: bookmark.format() } : {}),
                    ...(token === undefined ? {} : { authorization: `Bearer ${token}` }),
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
                    const output: unknown = await call.next();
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

                    return ObjectConnectionSocket.#readStreamed(output, serializer, ended);
                },
            ],
        });
    }

    /** Read where the socket opens. */
    locate(): Promise<string> {
        return this.#locate();
    }

    /** Read the caller's bearer token for a call at a URL, none for a caller without one. */
    async #token(url: string): Promise<string | undefined> {
        const { authorize } = this.#options;
        const authorized =
            authorize === undefined
                ? undefined
                : await authorize(new Request(url.replace(/^ws/u, "http")));

        return Bearer.token(authorized?.headers.get("authorization") ?? null);
    }

    /** Read a stream's failures with their reason and domain, or its abort or socket's close. */
    static #readStreamed(
        output: unknown,
        serializer: StandardRPCSerializer,
        ended: () => unknown,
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

                      return ended() ?? refused ?? error;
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

    /** Fail a call or follow whose socket closed, for its caller to resume. */
    static #lost(url: string, closed: CloseEvent): Error {
        // state the close and its reason
        const { code, reason } = closed;
        const message =
            reason === ""
                ? `connection is unavailable: the socket to '${url}' closed with '${code}'`
                : `connection is unavailable: the socket to '${url}' closed with '${code}': '${reason}'`;

        // resume at once after a planned close
        const isPlanned = WebSocketClosure.isPlanned(code);

        return SyncError.of("CONNECTION_UNAVAILABLE", message, isPlanned ? { retryAfter: 0 } : {});
    }
}
