import type * as sync from "@destack/sync";
import type { Caller } from "@destack/access";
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
import { waitAborted } from "@destack/environment";
import type { ApplyResult, PushResult } from "./replica.ts";
import { Observable } from "../client/observable.ts";

/** The results of a mutation's calls, in call order. */
const CALL_RESULTS = schema.array(schema.json());
/** The states of a connection, in the order a remote goes through them. */
const CONNECTION_STATES = ["connecting", "online", "offline"] as const;

/** Whom a forwarding node signs as: a principal it holds keys for, or one acting under grants. */
export type Signer = Pick<Caller, "subject" | "actors" | "grants">;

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
}

/** Whether a remote answers: before its first answer, answering, or unreachable since the last. */
export type ObjectConnectionState = (typeof CONNECTION_STATES)[number];

/** The verbs of connection states. */
export const ObjectConnectionState = {
    /** Every state. */
    all: CONNECTION_STATES,

    /** Combine remotes' states: offline once any is, else online once any is, else connecting. */
    combine(states: readonly ObjectConnectionState[]): ObjectConnectionState {
        // offline while any remote is
        if (states.includes("offline")) {
            return "offline";
        }
        // online once a remote answered, the others yet untried
        else if (states.includes("online")) {
            return "online";
        }
        // connecting before any answered
        else {
            return "connecting";
        }
    },
};

/** The connections of the remotes a node uses, combined into one. */
export class ObjectConnectionSet {
    /** The combined connection, connecting until a remote answers. */
    readonly connection = new Observable<ObjectConnectionState>("connecting");
    /** Each followed connection's latest state. */
    readonly #states = new Map<Observable<ObjectConnectionState>, ObjectConnectionState>();

    /** Follow a remote's connection until the signal aborts, once for each connection. */
    add(connection: Observable<ObjectConnectionState>, signal: AbortSignal): void {
        // follow each connection once
        if (this.#states.has(connection)) {
            return;
        }
        this.#states.set(connection, connection.value);

        // combine the states at each change, dropping the connection once it stops
        void (async () => {
            for await (const state of connection.watch(signal)) {
                this.#states.set(connection, state);
                this.#combine();
            }
            this.#states.delete(connection);
            this.#combine();
        })();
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
    /** Send an unstored event to an object's readers, as a signing principal or the caller. */
    readonly broadcast: (
        scope: string,
        object: Omit<sync.ObjectReference, "scope">,
        event: JsonValue,
        signer?: Signer,
    ) => Promise<void>;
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
            connection: new Observable<ObjectConnectionState>("offline"),
            stream: () => ({ [Symbol.asyncIterator]: () => ({ next: refuse }) }),
            request: refuse,
            push: refuse,
            apply: refuse,
            call: refuse,
            broadcast: refuse,
        };
    },

    /** A remote that never answers, as an offline machine: its follows wait until stopped. */
    unanswered(): ObjectRemote {
        return {
            connection: new Observable<ObjectConnectionState>("offline"),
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
            broadcast: never,
        };
    },

    /** A remote signing each unsigned verb as a signer, such as a person in this process. */
    signed(remote: ObjectRemote, signer: Signer): ObjectRemote {
        return {
            ...remote,
            stream: (subscription, signal) =>
                remote.stream(
                    { ...subscription, subject: subscription.subject ?? signer.subject },
                    signal,
                ),
            push: (home, push, signal) =>
                remote.push(home, { ...push, signer: push.signer ?? signer }, signal),
            apply: (subscription, pages, given) =>
                remote.apply(subscription, pages, given ?? signer),
            call: (scope, call, given) => remote.call(scope, call, given ?? signer),
            broadcast: (scope, object, event, given) =>
                remote.broadcast(scope, object, event, given ?? signer),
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
        const { mutation } = built;
        const home = object.readScope(name, nth(mutation.calls, 0).input);
        const [result = null] = await ObjectRemote.mutate(remote, home, mutation);

        return result;
    },

    /** Push one mutation to its home, answering its results or refusal. */
    async mutate(
        remote: ObjectRemote,
        home: string,
        mutation: sync.Mutation,
        signer?: Signer,
    ): Promise<readonly JsonValue[]> {
        // push the mutation alone, signed as given
        const pushed = await remote.push(home, {
            mutations: [mutation],
            chain: [],
            ...(signer === undefined ? {} : { signer }),
        });

        // answer its results, or throw its refusal
        const { outcome } = present(pushed.outcomes[0], `the outcome of mutation '${mutation.id}'`);
        if (!("value" in outcome)) {
            throw Failure.error(outcome.error);
        }

        return CALL_RESULTS.parse(outcome.value);
    },
};

/** Settle never, as a call to a machine that never answers. */
function never(): Promise<never> {
    return new Promise(() => {});
}
