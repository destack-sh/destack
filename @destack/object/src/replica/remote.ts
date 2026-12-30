import type * as sync from "@destack/sync";
import type { Caller } from "@destack/access";
import { Exchange } from "@destack/access/token";
import {
    type JsonObject,
    type JsonValue,
    nth,
    present,
    schema,
    type UuidEnvironment,
} from "@destack/schema";
import type { ObjectType } from "../object/object.ts";
import { Failure } from "@destack/error";
import { Message } from "@destack/locale";
import { Refusal, SyncError } from "@destack/sync";
import { waitAborted, TaskGroup } from "@destack/environment";
import {
    ACCESS_PUBLICATION,
    type ApplyResult,
    type PushResult,
    type StoreDescription,
    type ObjectTypeRequest,
    type ObjectStorePage,
} from "./replica.ts";
import type { SearchRequest, SearchResult } from "../client/search.ts";
import type { ObjectDescription } from "../object/description.ts";
import { canonicalize, type Digest } from "@destack/schema";
import type { graph, Kind } from "@destack/package";
import { Observable } from "../client/observable.ts";

/** The results of a mutation's calls, in call order. */
const CALL_RESULTS = schema.array(schema.json());

/** The maximum calls packed into one batched mutation. */
const BATCH_CALLS = 500;

/** A call of a type's routed method with its JSON input. */
export interface RoutedCall {
    /** The type. */
    readonly object: ObjectType;
    /** The method's name. */
    readonly method: string;
    /** The method's input. */
    readonly input: JsonObject;
}

/** Whom a forwarding node signs as: a principal it holds keys for, or one acting under grants. */
export type Signer = Pick<Caller, "subject" | "actors" | "grants" | "permissions">;

/** A signer: whom a store signs as, the caller it is at a home, and its key. */
export const Signer = {
    /** Sign a store's calls to a home as a caller, refusing a limited one without grants. */
    of(caller: Caller): Signer {
        Exchange.require(caller);
        const { subject, actors, grants, permissions } = caller;

        return { subject, actors, grants, permissions };
    },

    /** Read the caller a signer signs as, without the groups and contacts its home verifies. */
    caller({ subject, actors, grants, permissions }: Signer): Caller {
        return { subject, actors, groups: [], contacts: [], grants, permissions };
    },

    /** Key a signer by all it signs with, its permissions among it. */
    key({ subject, actors, grants, permissions }: Signer): string {
        return canonicalize({ subject, actors, grants, permissions });
    },
};

/** One home's mutations a follower pushes through its remote. */
export interface Push {
    /** The mutations, in the order the follower committed them. */
    readonly mutations: readonly sync.Mutation[];
    /** The follower instance writing ephemeral objects, absent for durable mutations. */
    readonly writerId?: string;
    /** The scopes the follower's replica reads, nearest first. */
    readonly chain: readonly string[];
    /** The principal a forwarding node signs the mutations as, absent for the caller's own. */
    readonly signer?: Signer;
    /** The pushing node's log, under which a queueing receiver publishes the outcomes. */
    readonly origin?: string;
    /** Whether they waited in a queue, whose elevated calls the home refuses. */
    readonly isQueued: boolean;
}

/** The failures of the replicas of a scope, by publication. */
const replicaFailures = schema.record(schema.string(), Failure);

/** Whether a remote answers: not yet, online, failing for a scope, or offline. */
const connectionState = schema.discriminatedUnion("status", [
    schema.object({ status: schema.literal("connecting") }),
    schema.object({ status: schema.literal("online") }),
    schema.object({ status: schema.literal("failing"), failures: replicaFailures }),
    schema.object({ status: schema.literal("offline"), failure: Failure }),
]);
/** Whether a remote answers, and why not once failing or offline. */
export type ObjectConnectionState = schema.Infer<typeof connectionState>;

/** The connecting state, one object so an unchanged state stays identical. */
const CONNECTING: ObjectConnectionState = { status: "connecting" };
/** The online state, one object so an unchanged state stays identical. */
const ONLINE: ObjectConnectionState = { status: "online" };

/** The schema and verbs of connection states. */
export const ObjectConnectionState = Object.assign(connectionState, {
    /** The state before a remote's first answer. */
    connecting: CONNECTING,
    /** The state of a remote that answers. */
    online: ONLINE,

    /** Read a remote unreachable since its last answer, and why. */
    offline(error: unknown): ObjectConnectionState {
        return { status: "offline", failure: Failure.of(error) };
    },

    /** Report whether a state is offline. */
    isOffline(state: ObjectConnectionState): boolean {
        return state.status === "offline";
    },

    /** Read why a remote refuses the connection for good, absent while it may answer. */
    refusal(state: ObjectConnectionState): Error | undefined {
        return state.status === "offline" && !Failure.isTransient(state.failure)
            ? Failure.error(state.failure)
            : undefined;
    },

    /** Report whether an error is a state's refusal. */
    isRefusal(state: ObjectConnectionState, error: unknown): boolean {
        // read the state's refusal
        const refusal = ObjectConnectionState.refusal(state);
        if (refusal === undefined) {
            return false;
        }

        // compare domain and reason
        const refused = Failure.of(refusal);
        const failure = Failure.of(error);

        return refused.domain === failure.domain && refused.reason === failure.reason;
    },

    /** Read the failure of an object type's replica, absent while it is up to date. */
    failure(state: ObjectConnectionState, object: ObjectType): Failure | undefined {
        return state.status === "failing" && object.storage !== "local"
            ? (state.failures[object.publication] ?? state.failures[ACCESS_PUBLICATION])
            : undefined;
    },

    /** Report whether two states match: one status and one failure. */
    equals(left: ObjectConnectionState, right: ObjectConnectionState): boolean {
        // compare offline states by their failures
        if (left.status === "offline" && right.status === "offline") {
            const { failure } = left;
            const other = right.failure;

            return (
                failure.code === other.code &&
                failure.reason === other.reason &&
                failure.message === other.message
            );
        }
        // compare failing states by their failures
        else if (left.status === "failing" && right.status === "failing") {
            return canonicalize(left.failures) === canonicalize(right.failures);
        }

        return left.status === right.status;
    },

    /** Combine remotes' states: the first offline, else failing one, else online once any is. */
    combine(states: readonly ObjectConnectionState[]): ObjectConnectionState {
        // offline while any remote is, with its failure
        const offline = states.find((state) => state.status === "offline");
        if (offline !== undefined) {
            return offline;
        }

        // failing while any remote is, with each failure
        const failing = states.flatMap((state) =>
            state.status === "failing" ? Object.entries(state.failures) : [],
        );
        if (failing.length > 0) {
            return { status: "failing", failures: Object.fromEntries(failing) };
        }
        // online once a remote answered, the others yet untried
        else if (states.some((state) => state.status === "online")) {
            return ONLINE;
        }
        // connecting before any answered
        else {
            return CONNECTING;
        }
    },
});

/** A change its home refused, with its title and its text. */
export const ObjectRefusal = Refusal.extend({
    /** What the change did, such as New task. */
    title: Message,
    /** The text the person wrote in it, empty for none. */
    text: schema.string(),
});
/** A change its home refused, with its title. */
export type ObjectRefusal = schema.Infer<typeof ObjectRefusal>;

/** A node's sync: its connection and the changes it pulls and pushes. */
const objectSync = schema.object({
    /** Whether the node's remotes answer. */
    connection: connectionState,
    /** The changes the node pulls from their homes. */
    pull: schema.object({
        /** The failures of the replicas of each scope, by scope. */
        failing: schema.record(schema.string(), replicaFailures),
    }),
    /** The changes the node pushes to their homes. */
    push: schema.object({
        /** How many changes wait for their homes, by the outbox that pushes them. */
        waiting: schema.record(schema.uuidv7(), schema.number().int().positive()),
        /** The changes their homes refused, until dismissed. */
        refusals: schema.array(ObjectRefusal),
        /** The change whose pushes keep failing, which the later ones wait for, null for none. */
        failing: ObjectRefusal.nullable(),
    }),
});
/** A node's sync: its connection and the changes it pulls and pushes. */
export type ObjectSync = schema.Infer<typeof objectSync>;

/** The schema and verbs of a node's sync. */
export const ObjectSync = Object.assign(objectSync, {
    /** The sync before a remote's first answer, with nothing to push. */
    connecting: {
        connection: CONNECTING,
        pull: { failing: {} },
        push: { waiting: {}, refusals: [], failing: null },
    } satisfies ObjectSync,

    /** Follow a scope's connection until aborted, failing while its replicas fail. */
    connection(
        sync: Observable<ObjectSync>,
        scope: string,
        signal: AbortSignal,
    ): Observable<ObjectConnectionState> {
        // read the failures of the scope
        const read = ({ connection, pull }: ObjectSync): ObjectConnectionState => {
            const failures = pull.failing[scope];

            return connection.status === "online" && failures !== undefined
                ? { status: "failing", failures }
                : connection;
        };

        // follow each change
        const state = new Observable(read(sync.value));
        const stop = sync.listen((next) => {
            const connection = read(next);
            if (!ObjectConnectionState.equals(state.value, connection)) {
                state.set(connection);
            }
        });
        signal.addEventListener("abort", stop, { once: true });

        return state;
    },

    /** Count the changes waiting in every outbox. */
    waiting({ push }: { readonly push: Pick<ObjectSync["push"], "waiting"> }): number {
        return Object.values(push.waiting).reduce((total, count) => total + count, 0);
    },
});

/** The connections of the remotes a node uses, combined into one. */
export class ObjectConnectionSet {
    /** The combined connection, connecting until a remote answers. */
    readonly connection = new Observable<ObjectConnectionState>(ObjectConnectionState.connecting);
    /** Each followed connection's latest state. */
    readonly #states = new Map<Observable<ObjectConnectionState>, ObjectConnectionState>();
    /** The watches of the followed connections. */
    readonly #tasks = new TaskGroup();

    /** Follow a remote's connection until the signal aborts, once for each connection. */
    add(connection: Observable<ObjectConnectionState>, signal: AbortSignal): void {
        // follow each connection once
        if (this.#states.has(connection)) {
            return;
        }
        this.#states.set(connection, connection.value);

        // combine the states at each change, dropping the connection once it stops
        this.#tasks.run(async (closing) => {
            try {
                for await (const state of connection.watch(AbortSignal.any([closing, signal]))) {
                    this.#states.set(connection, state);
                    this.#combine();
                }
            } catch (error) {
                // end once the caller stops following
                if (error !== signal.reason) {
                    throw error;
                }
            } finally {
                this.#states.delete(connection);
                this.#combine();
            }
        });
    }

    /** Stop following the connections. */
    async close(): Promise<void> {
        await this.#tasks.close();
    }

    /** Take the combined state of the followed connections, connecting without any. */
    #combine(): void {
        this.connection.setIfChanged(ObjectConnectionState.combine([...this.#states.values()]));
    }
}

/** A node another node follows and writes through: the machine serving a scope, or a device. */
export interface ObjectRemote extends sync.Publisher {
    /** Whether the remote answers now, followed through each change. */
    readonly connection: Observable<ObjectConnectionState>;
    /** Stream a subscription's pages from its position, or a snapshot without one. */
    readonly stream: (
        subscription: sync.Subscription,
        signal: AbortSignal,
    ) => AsyncIterable<ObjectStorePage>;
    /** Push one home's mutations, answering their outcomes and watermark. */
    readonly push: (home: string, push: Push, signal?: AbortSignal) => Promise<PushResult>;
    /** Apply pages to a replica at its target's home, as a signing principal or the caller. */
    readonly apply: (
        subscription: sync.Subscription,
        pages: readonly sync.Page[],
        signer?: Signer,
    ) => Promise<ApplyResult>;
    /** Answer a reading call in the scope it reads, as a signing principal or the caller. */
    readonly call: (scope: string, call: sync.Call, signer?: Signer) => Promise<JsonValue>;
    /** Search a scope at its home. */
    readonly search: (request: SearchRequest, signal?: AbortSignal) => Promise<SearchResult>;
    /** Send an unstored event to an object's readers, as a signing principal or the caller. */
    readonly broadcast: (
        scope: string,
        object: Omit<sync.ObjectReference, "scope">,
        event: JsonValue,
        signer?: Signer,
    ) => Promise<void>;

    /** Open the sockets anew at their next calls, as the caller's session is now. */
    readonly reconnect: () => Promise<void>;
    /** Describe the store serving a scope: the packages it serves, with their builds. */
    readonly describe: (scope: string, signal?: AbortSignal) => Promise<StoreDescription>;
    /** Read the caller the store serving a scope verified for this remote, as its checks see it. */
    readonly caller: (scope: string, signal?: AbortSignal) => Promise<Caller>;
    /** Read a build's declarations of a kind at the store serving a scope. */
    readonly declarations: (
        scope: string,
        build: Digest,
        kind: Kind["identity"],
        signal?: AbortSignal,
    ) => Promise<graph.Declaration[]>;
    /** Describe some object types the store serving a scope serves, every one when given none. */
    readonly types: (
        scope: string,
        request?: ObjectTypeRequest,
        signal?: AbortSignal,
    ) => Promise<ObjectDescription[]>;
}

/** A node another node follows and writes through. */
export const ObjectRemote = {
    /** Report whether a follow source also takes writes, as a remote does. */
    is(publisher: sync.Publisher): publisher is ObjectRemote {
        return "push" in publisher;
    },

    /** A remote of local objects alone, refusing every call to a server with a refusal. */
    local(refusal: () => Error): ObjectRemote {
        const refuse = () => Promise.reject(refusal());

        return {
            connection: new Observable(ObjectConnectionState.offline(refusal())),
            stream: () => ({ [Symbol.asyncIterator]: () => ({ next: refuse }) }),
            request: refuse,
            push: refuse,
            apply: refuse,
            call: refuse,
            search: refuse,
            broadcast: refuse,
            reconnect: async () => {},
            describe: refuse,
            caller: refuse,
            declarations: refuse,
            types: refuse,
        };
    },

    /** A remote that never answers, as an offline machine: its follows wait until stopped. */
    unanswered(): ObjectRemote {
        return {
            connection: new Observable(
                ObjectConnectionState.offline(
                    SyncError.of(
                        "CONNECTION_UNAVAILABLE",
                        "connection is unavailable: the remote does not answer",
                    ),
                ),
            ),
            stream: (_subscription, signal) => ({
                [Symbol.asyncIterator]: () => ({
                    next: async () => {
                        // end once stopped
                        await waitAborted(signal);

                        return { done: true, value: undefined };
                    },
                }),
            }),
            request: never,
            push: never,
            apply: never,
            call: never,
            search: never,
            broadcast: never,
            reconnect: never,
            describe: never,
            caller: never,
            declarations: never,
            types: never,
        };
    },

    /** Run a routed method by name with JSON input in a scope: read a query, push a change. */
    async run(
        remote: ObjectRemote,
        object: ObjectType,
        name: string,
        input: JsonObject,
        scope: string,
        environment: UuidEnvironment,
    ): Promise<JsonValue> {
        // answer a query in the scope it reads
        const built = object.callFrom(name, input, scope, environment);
        if (built.kind === "query") {
            return remote.call(object.readScope(name, built.call.input), built.call);
        }

        // push a change to the home of the scope it acts in, failing with its refusal
        const { mutation, writerId } = built;
        const home = object.readScope(name, nth(mutation.calls, 0).input);
        const { results } = await ObjectRemote.mutate(
            remote,
            home,
            mutation,
            undefined,
            undefined,
            writerId,
        );
        const [result = null] = results;

        return result;
    },

    /** Run calls of routed methods in a scope in order, the changes of one home as one mutation. */
    async runMany(
        remote: ObjectRemote,
        calls: readonly RoutedCall[],
        scope: string,
        environment: UuidEnvironment,
    ): Promise<JsonValue[]> {
        // build each call first, so an invalid input fails before any remote work
        const built = calls.map(({ object, method, input }) => {
            const call = object.callFrom(method, input, scope, environment);
            const recorded = call.kind === "query" ? call.call : nth(call.mutation.calls, 0);

            return { ...call, home: object.readScope(method, recorded.input) };
        });
        const results: JsonValue[] = [];
        let index = 0;
        while (index < built.length) {
            // run a query by itself
            const first = nth(built, index);
            if (first.kind === "query") {
                results.push(await remote.call(first.home, first.call));
                index += 1;
                continue;
            }

            // take the changes after it of the same home and writer
            const { home, writerId, mutation } = first;
            const packed: sync.Call[] = [];
            for (const next of built.slice(index)) {
                const isJoining =
                    next.kind === "mutation" && next.writerId === writerId && next.home === home;
                if (!isJoining || packed.length + next.mutation.calls.length > BATCH_CALLS) {
                    break;
                }
                packed.push(...next.mutation.calls);
                index += 1;
            }

            // push them as one mutation
            const pushed = await ObjectRemote.mutate(
                remote,
                home,
                { id: mutation.id, calls: packed },
                undefined,
                undefined,
                writerId,
            );
            results.push(...pushed.results);
        }

        return results;
    },

    /** Push one mutation to its home, answering its results and watermark, or its refusal. */
    async mutate(
        remote: Pick<ObjectRemote, "push">,
        home: string,
        mutation: sync.Mutation,
        signer?: Signer,
        signal?: AbortSignal,
        writerId?: string,
    ): Promise<{ readonly results: readonly JsonValue[]; readonly watermark: sync.Watermark }> {
        // push the mutation alone, signed as given and by its writer, until stopped
        const pushed = await remote.push(
            home,
            {
                mutations: [mutation],
                chain: [],
                isQueued: false,
                ...(signer === undefined ? {} : { signer }),
                ...(writerId === undefined ? {} : { writerId }),
            },
            signal,
        );

        // answer its results with the watermark holding them, or throw its refusal
        const { outcome } = present(pushed.outcomes[0], `the outcome of mutation '${mutation.id}'`);
        if (!("value" in outcome)) {
            throw Failure.error(outcome.error);
        }

        return { results: CALL_RESULTS.parse(outcome.value), watermark: pushed.watermark };
    },
};

/** Settle never, as a call to a machine that never answers. */
function never(): Promise<never> {
    return new Promise(() => {});
}
