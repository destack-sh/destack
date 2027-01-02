import type { Channel } from "@destack/db";
import { type Environment, abortable, TaskGroup } from "@destack/environment";
import { Failure } from "@destack/error";
import { canonicalize, type JsonObject, JsonValue, present, schema, Uuid } from "@destack/schema";
import * as sync from "@destack/sync";
import { ObjectError } from "../error/error.ts";
import { ObjectDescription } from "../object/description.ts";
import { type Attributes, TelemetryScope } from "@destack/telemetry";
import type { ObjectReplica } from "../client/replica.ts";
import type { MutationContext } from "../client/submission.ts";
import { Subscription } from "../client/query.ts";
import type { DeviceReplica } from "../device/replica.ts";
import type { ObjectType } from "../object/object.ts";
import { traceCalls } from "../procedure/telemetry.ts";
import type { FindResult } from "../query/item.ts";
import {
    type Advance,
    CHANNEL_SYSTEM,
    type ChannelFrame,
    FOLLOWS,
    items,
    ITEMS_ATTRIBUTE,
    NODE,
    ObjectChannel,
    type ObjectSend,
    type RowChange,
    type Send,
    type SendOf,
} from "./channel.ts";
import { ObjectConnectionState, type ObjectRemote, type ObjectSync } from "./remote.ts";

/** The encoder of the parties' OTLP/JSON exports, which travel as text. */
const ENCODER = new TextEncoder();

/** An ephemeral object, by its identifier. */
const EphemeralObject = schema.looseObject({ id: schema.string() });

/** A party's mutation open at the serving node, until it commits or cancels. */
interface ChannelMutation {
    /** The replica the mutation writes to. */
    readonly replica: ObjectReplica;
    /** The mutation the invokes predict in. */
    readonly mutation: MutationContext;
    /** Resolves to queue the mutation, rejects to drop it. */
    readonly closed: PromiseWithResolvers<void>;
}

/** A prediction to send a party. */
interface Prediction {
    /** The position it stands at, with its value. */
    readonly change: Advance;
    /** The trace of the call that made it. */
    readonly trace: ReturnType<Environment["telemetry"]["context"]["active"]>;
    /** Tell that it was sent. */
    readonly sent: () => void;
}

/** The device's end of a channel, which answers its parties. */
export class ObjectChannelServer {
    /** The channel to the parties. */
    readonly #channel: Channel<ChannelFrame>;
    /** The node's remote, for the replica verbs. */
    readonly #remote: ObjectRemote;
    /** The replica of each scope. */
    readonly #replicas: (scope: string) => Promise<DeviceReplica>;
    /** The serving node, which stores the parties' telemetry. */
    readonly #node: Pick<ObjectReplica, "$sync"> & Pick<DeviceReplica, "$export" | "$packages">;
    /** Wait until a party ends, such as a tab that closes or crashes, or until a signal aborts. */
    readonly #ended: (party: string, signal: AbortSignal) => Promise<void>;
    /** The spans of the answers. */
    readonly #scope: TelemetryScope;
    /** The telemetry of the node. */
    readonly #telemetry: Environment["telemetry"];
    /** Trace each answer: a span and a duration. */
    readonly #trace: ReturnType<typeof traceCalls>;
    /** The identifier the parties know the node by. */
    readonly #id: string;
    /** The parties with anything open. */
    readonly #parties = new Map<string, ObjectChannelParty>();
    /** The answers running, by party and send. */
    readonly #running = new Map<string, AbortController>();
    /** The predictions running, which their parties are told of before the server closes. */
    readonly #predictions = new Set<Promise<void>>();
    /** The open work, which stops with the server. */
    readonly #tasks = new TaskGroup();
    /** Stop taking frames. */
    readonly #stop: () => void;

    /** Serve a node's remote to every party of a channel. */
    constructor(
        channel: Channel<unknown>,
        options: {
            readonly node: Pick<ObjectReplica, "$sync"> &
                Pick<DeviceReplica, "$export" | "$packages">;
            readonly remote: ObjectRemote;
            readonly replicas: (scope: string) => Promise<DeviceReplica>;
            readonly ended: (party: string, signal: AbortSignal) => Promise<void>;
        },
        environment: Environment,
    ) {
        // take the node
        this.#node = options.node;
        this.#remote = options.remote;
        this.#replicas = options.replicas;
        this.#ended = options.ended;
        this.#id = Uuid.v7(environment);

        // take the parties' frames
        this.#telemetry = environment.telemetry;
        this.#scope = TelemetryScope.of(import.meta.destack.package, environment.telemetry);
        this.#trace = traceCalls("server", CHANNEL_SYSTEM, environment);
        this.#channel = ObjectChannel.propagate(
            channel,
            (to) => to === NODE,
            (error) => globalThis.reportError(error),
            this.#scope,
            environment.telemetry,
        );
        this.#stop = this.#channel.listen({ receive: (frame) => this.#receive(frame) });

        // tell the parties of the node, and of each change of its sync
        this.#tasks.run(async (signal) => {
            for await (const value of this.#node.$sync.watch(signal)) {
                this.#announce(value);
            }
        });
    }

    /** Stop serving, after telling the parties each prediction the node made. */
    async close(): Promise<void> {
        // take no more frames and abort the open answers
        this.#stop();
        const closed = this.#tasks.close();
        closed.catch(() => undefined);

        // tell it stopped once its predictions are told, so the next node repeats none of them
        await Promise.allSettled(this.#predictions);
        this.#channel.notify({ kind: "stopped" });
        await closed;
    }

    /** Tell the parties the node, its sync and its packages. */
    #announce(state: ObjectSync): void {
        const packages = this.#node.$packages;
        this.#channel.notify({ kind: "serving", node: this.#id, sync: state, packages });
    }

    /** Take a party's frame. */
    #receive(frame: ChannelFrame): void {
        // answer a probe
        if (frame.kind === "probe") {
            this.#announce(this.#node.$sync.value);
        }
        // answer a send
        else if (frame.kind === "send") {
            const key = `${frame.from} ${frame.id}`;
            const party = this.#party(frame.from);
            party.answers += 1;
            const answering = this.#tasks.run(async (signal) => {
                const labels = ObjectChannelServer.#labels(frame.send);
                try {
                    await this.#trace([frame.send.verb], () => this.#answer(frame, party, signal), {
                        labels,
                        isLasting: FOLLOWS.has(frame.send.verb),
                    });
                } finally {
                    this.#running.delete(key);
                    party.answers -= 1;
                    this.#release(party);
                }
            });
            this.#running.set(key, answering);
        }
        // abort an abandoned one
        else if (frame.kind === "abort") {
            this.#running.get(`${frame.from} ${frame.id}`)?.abort();
        }
    }

    /** Read a party, opening it at its first send. */
    #party(id: string): ObjectChannelParty {
        // read an open one
        const known = this.#parties.get(id);
        if (known !== undefined) {
            return known;
        }

        // open it, and close it once it ends
        const party = new ObjectChannelParty(
            id,
            this.#channel,
            this.#scope,
            this.#telemetry,
            () => {
                this.#tasks.run(async (signal) => {
                    await this.#ended(id, signal);
                    await party.close(signal);
                    this.#release(party);
                });
            },
        );
        this.#parties.set(id, party);

        return party;
    }

    /** Forget a party without anything open. */
    #release(party: ObjectChannelParty): void {
        if (party.isIdle) {
            this.#parties.delete(party.id);
        }
    }

    /** Answer one send with the node's remote as the principal. */
    async #answer(
        frame: Extract<ChannelFrame, { readonly kind: "send" }>,
        party: ObjectChannelParty,
        signal: AbortSignal,
    ): Promise<void> {
        // read the send and where its answer goes
        const { from: to, id, send } = frame;
        const channel = this.#channel;
        const remote = this.#remote;
        try {
            // stream the pages, then end
            if (send.verb === "stream") {
                for await (const page of remote.stream(send.subscription, signal)) {
                    channel.notify({ kind: "page", to, id, page });
                }
                channel.notify({ kind: "answer", to, id, value: null });
            }
            // declare more types in the scope's replica, describing what the party lacks of them
            else if (send.verb === "declare") {
                party.add(send.scope, send.types);
                await party.ready(send.scope);
                const replica = await this.#replicas(send.scope);

                // declare every found type in the batch, leaving missing ones for each caller to refuse
                try {
                    await party.declare(send.scope, replica);
                } catch (error) {
                    if (!ObjectError.is(error, "TYPE_NOT_FOUND")) {
                        throw error;
                    }
                }
                const value = await this.#scope.span(
                    "destack.object.describe",
                    {
                        "destack.scope.id": send.scope,
                        "destack.object.types": send.types.map((type) =>
                            sync.ObjectTypeReference.key(type),
                        ),
                    },
                    (span): JsonValue => {
                        // describe them with their references, noting which
                        const { types, known } = send;
                        const descriptions = replica.$store.types({ types, known });
                        span.setAttributes({
                            "destack.object.described": descriptions.map((each) =>
                                ObjectDescription.key(each),
                            ),
                        });

                        return descriptions;
                    },
                );
                channel.notify({ kind: "answer", to, id, value });
            }
            // stream a read's values from the scope's node until abandoned, others whole
            else if (
                send.verb === "rows" ||
                send.verb === "results" ||
                send.verb === "hits" ||
                send.verb === "permissions"
            ) {
                const replica = await this.#replica(send, party);
                if (send.verb === "rows") {
                    const live = ObjectChannelServer.#rows(send, replica);
                    await party.follow(id, replica, live, rowChanges(), signal);
                } else {
                    const subscription = ObjectChannelServer.#subscription(send, replica);
                    const live =
                        send.verb === "hits"
                            ? subscription
                            : Subscription.whole(subscription, () => false);
                    await party.follow(id, replica, live, wholeChanges(), signal);
                }
            }
            // send a read's value once, then end
            else if (send.verb === "find" || send.verb === "get" || send.verb === "measure") {
                const replica = await this.#replica(send, party);
                const { query } = send;
                const object = ObjectChannelServer.#object(replica, send.type);
                const value =
                    send.verb === "find"
                        ? await replica.$source.find(object, query)
                        : send.verb === "get"
                          ? await replica.$source.get(object, query, send.references)
                          : await replica.$source.measure(object, query);
                channel.notify({ kind: "value", to, id, value });
                channel.notify({ kind: "answer", to, id, value: null });
            }
            // answer a write's prediction, then its home's answer
            else if (send.verb === "mutate") {
                const replica = await this.#replica(send, party);
                if (await ObjectChannelServer.#isQueued(send, replica)) {
                    await this.#resume(frame, party, replica, send, signal);
                    return;
                }
                const object = ObjectChannelServer.#object(replica, send.type);

                // send the prediction at its position, unless the node stops before it
                signal.throwIfAborted();
                const submission = replica.$call(
                    object,
                    send.method,
                    send.input,
                    { id: send.mutation, actor: send.actor, signal },
                    { release: send.release, edition: send.edition },
                );
                await this.#predict(async () => {
                    const value = await this.#scope.span(
                        "destack.channel.predict",
                        {},
                        () => submission.predicted,
                    );
                    await party.predict(id, replica, { value });
                });

                // send the home's answer
                const answered = await abortable(Promise.resolve(submission), signal);

                // delete an ephemeral object once its party ends
                if (object.storage === "ephemeral") {
                    const { method, input, actor } = send;
                    party.record(replica, object, { method, input, answer: answered }, actor);
                }
                channel.notify({
                    kind: "answer",
                    to,
                    id,
                    value: schema.json().parse(answered ?? null),
                });
            }
            // answer a read method's value
            else if (send.verb === "ask") {
                const replica = await this.#replica(send, party);
                const object = ObjectChannelServer.#object(replica, send.type);
                const value = await replica.$ask(object, send.method, send.input, send.actor, {
                    release: send.release,
                    edition: send.edition,
                });
                channel.notify({
                    kind: "answer",
                    to,
                    id,
                    value: schema.json().parse(value ?? null),
                });
            }
            // open a mutation, predicting the party's invokes as one mutation until it commits
            else if (send.verb === "mutation") {
                const replica = await this.#replica(send, party);
                if (await ObjectChannelServer.#isQueued(send, replica)) {
                    await this.#resume(frame, party, replica, send, signal);
                    return;
                }

                // drop it once its party abandons it or the node stops
                const closed = Promise.withResolvers<void>();
                closed.promise.catch(() => undefined);
                const drop = () => closed.reject(signal.reason);
                signal.addEventListener("abort", drop, { once: true });

                // predict the party's calls until it commits
                const submission = replica.$mutation(
                    async (mutation) => {
                        party.mutations.set(send.mutation, { replica, mutation, closed });
                        channel.notify({ kind: "value", to, id, value: "open" });
                        await closed.promise;
                    },
                    { id: send.mutation, actor: send.actor, signal },
                );

                // send the prediction's position, then the home's answer
                await this.#predict(async () => {
                    await submission.predicted.finally(() => party.mutations.delete(send.mutation));
                    await party.predict(id, replica, {});
                });
                await abortable(Promise.resolve(submission), signal);
                channel.notify({ kind: "answer", to, id, value: null });
            }
            // predict one call of a party's open mutation
            else if (send.verb === "invoke") {
                const open = present(
                    party.mutations.get(send.mutation),
                    `mutation '${send.mutation}'`,
                );
                const object = ObjectChannelServer.#object(open.replica, send.type);
                const value = await open.mutation.call(object, send.method, send.input, {
                    release: send.release,
                    edition: send.edition,
                });
                channel.notify({
                    kind: "answer",
                    to,
                    id,
                    value: schema.json().parse(value ?? null),
                });
            }
            // end a party's mutation, queueing its mutation or dropping it
            else if (send.verb === "commit" || send.verb === "cancel") {
                const open = present(
                    party.mutations.get(send.mutation),
                    `mutation '${send.mutation}'`,
                );
                if (send.verb === "commit") {
                    open.closed.resolve();
                } else {
                    open.closed.reject(new Error("the party cancelled the mutation"));
                }
                channel.notify({ kind: "answer", to, id, value: null });
            }
            // undo or redo the person's latest group, answering its prediction, then its home's answer
            else if (send.verb === "undo" || send.verb === "redo") {
                const replica = await this.#replicas(send.scope);
                const undoStack = replica.$undoStack;
                const submission = send.verb === "undo" ? undoStack.undo() : undoStack.redo();
                const predicted = await submission.predicted;
                await party.predict(id, replica, { value: predicted });
                const value = await abortable(Promise.resolve(submission), signal);
                channel.notify({ kind: "answer", to, id, value });
            }
            // close the open group, or read the latest entry in a state
            else if (send.verb === "close" || send.verb === "latest") {
                const { $undoStack: undoStack } = await this.#replicas(send.scope);
                const value =
                    send.verb === "close"
                        ? await undoStack.close().then(() => null)
                        : schema.json().parse((await undoStack.latest(send.state)) ?? null);
                channel.notify({ kind: "answer", to, id, value });
            }
            // answer a scope's chain at the scope's node
            else if (send.verb === "chain") {
                const chain = await (await this.#replicas(send.scope)).$chain(send.of);
                channel.notify({ kind: "answer", to, id, value: [...chain] });
            }
            // answer once the scope's node has the caller's access rows and the party's later types
            else if (send.verb === "ready") {
                const opened = this.#replicas(send.scope);
                const upgraded = party.upgrade(
                    send.scope,
                    send.types,
                    opened.then(
                        async (replica) => await replica.$upgrade(send.types, send.package),
                    ),
                );
                const ready = opened.then(async (replica) => await replica.$ready);
                await abortable(Promise.all([ready, upgraded]), signal);
                channel.notify({ kind: "answer", to, id, value: null });
            }
            // remove a refused change at the scope's node
            else if (send.verb === "dismiss") {
                await (await this.#replicas(send.scope)).$dismiss(send.mutation);
                channel.notify({ kind: "answer", to, id, value: null });
            }
            // push a failing or a refused change again at the scope's node
            else if (send.verb === "retry") {
                await (await this.#replicas(send.scope)).$retry(send.mutation);
                channel.notify({ kind: "answer", to, id, value: null });
            }
            // store a party's telemetry at the node until delivered
            else if (send.verb === "export") {
                await this.#node.$export(send.signal, ENCODER.encode(send.body));
                channel.notify({ kind: "answer", to, id, value: null });
            }
            // stream what the person can undo and redo until abandoned
            else if (send.verb === "history") {
                const { $undoStack: undoStack } = await this.#replicas(send.scope);
                for await (const value of undoStack.watch(signal)) {
                    channel.notify({ kind: "value", to, id, value });
                }
                channel.notify({ kind: "answer", to, id, value: null });
            }
            // answer any other verb
            else {
                const value = await ObjectChannelServer.#run(send, remote);
                channel.notify({ kind: "answer", to, id, value });
            }
        } catch (error) {
            // log and answer the failure
            if (!signal.aborted) {
                const failure = Failure.of(error);
                this.#scope.log.warn("destack.channel.failed", {
                    "destack.channel.verb": send.verb,
                    ...("scope" in send ? { "destack.scope.id": send.scope } : {}),
                    ...Failure.attributes(failure),
                });
                channel.notify({ kind: "fail", to, id, failure });
            }
        }
    }

    /** Run a prediction and tell its party, which the server waits for before it closes. */
    async #predict(run: () => Promise<void>): Promise<void> {
        const predicting = run();
        this.#predictions.add(predicting);
        await predicting.finally(() => this.#predictions.delete(predicting));
    }

    /** Answer a mutation a node before this one queued, once its home settles it. */
    async #resume(
        frame: Extract<ChannelFrame, { readonly kind: "send" }>,
        party: ObjectChannelParty,
        replica: DeviceReplica,
        send: SendOf<"mutate" | "mutation">,
        signal: AbortSignal,
    ): Promise<void> {
        // wait for its outcome from before the party sees it
        const { from: to, id } = frame;
        const outcome = replica.$outcome(send.mutation);
        outcome.catch(() => undefined);
        if (send.verb === "mutation") {
            await party.predict(id, replica, {});
        }

        // read the result of its one call, none where its home answered an ended node
        const [result] = (await abortable(outcome, signal)) ?? [];
        const value = send.verb === "mutate" ? schema.json().parse(result ?? null) : null;

        // send a call's prediction before its answer, so the party's follows show it first
        if (send.verb === "mutate") {
            await party.predict(id, replica, { value });
        }
        this.#channel.notify({ kind: "answer", to, id, value });
    }

    /** Read a send's replica and declare its missing types, beside those of its party. */
    async #replica(send: ObjectSend, party: ObjectChannelParty): Promise<DeviceReplica> {
        // wait for the party's later types, and for the store to change its tables
        await party.ready(send.scope);
        const replica = await this.#replicas(send.scope);
        await replica.$migrated;

        // declare the party's types, which its reads name by relation, unless the home is offline
        if (party.lacking(send.scope, replica).length > 0) {
            const online = new AbortController();
            await Promise.race([
                party.declare(send.scope, replica),
                replica.$sync.until(
                    ({ connection }) => ObjectConnectionState.isOffline(connection),
                    online.signal,
                ),
            ]).catch(() => undefined);
            online.abort();
        }

        // declare the types the send reads that the replica lacks
        const types = ObjectChannelServer.#types(send);
        const missing = types.filter(
            (type) => !replica.$objects.value.some((each) => each.isTypeOf(type)),
        );
        if (missing.length > 0) {
            await replica.$declare(missing);
        }

        return replica;
    }

    /** Label a send's span with the types and method it reaches, and a search's text length. */
    static #labels(send: Send): Attributes {
        // a search's types and how much it searches for
        if (send.verb === "hits") {
            return {
                "destack.object.type": (send.types ?? []).map(({ type }) => type),
                "destack.search.length": send.text.length,
            };
        }
        // a call's type and method
        else if (send.verb === "ask" || send.verb === "mutate") {
            return { "destack.object.type": send.type.type, "destack.object.method": send.method };
        }
        // a read's type
        else if ("query" in send) {
            return { "destack.object.type": send.type.type };
        }
        // nothing to label
        else {
            return {};
        }
    }

    /** List the object types a send reads. */
    static #types(send: ObjectSend): readonly sync.ObjectTypeReference[] {
        // a search's types
        if (send.verb === "hits") {
            return send.types ?? [];
        }
        // the type of an object whose permissions it reads
        else if (send.verb === "permissions") {
            return [sync.ObjectTypeReference.of(send.target)];
        }
        // the types of a mutation's calls
        else if (send.verb === "mutation") {
            return send.types;
        }
        // the type of a read or a method
        else {
            return [send.type];
        }
    }

    /** Check whether a node before this one queued a mutation, whose calls run once. */
    static async #isQueued(
        send: SendOf<"mutate" | "mutation">,
        replica: DeviceReplica,
    ): Promise<boolean> {
        // take what the party knows
        if (send.stage !== "sent") {
            return send.stage === "predicted";
        }

        // read it from the queue, which the nodes of a device share
        // NOTE #Robustness: a change composed into the one before it leaves no identifier there,
        //  so one whose node ended before telling its prediction runs twice
        const { $prediction: prediction, $database: database } = replica;
        const outcomes = await prediction.outcomes(database, [send.mutation]);

        return outcomes.get(send.mutation)?.kind !== "settled";
    }

    /** Follow a read on a node, its values as the channel sends them. */
    static #subscription(
        send: Extract<Send, { readonly verb: "results" | "hits" | "permissions" }>,
        replica: DeviceReplica,
    ): Subscription<unknown> {
        // follow what the caller may do on an object
        if (send.verb === "permissions") {
            return replica.$permissions(send.target);
        }

        // search the named types
        if (send.verb === "hits") {
            const { scope: _scope, verb: _verb, text, types, ...options } = send;
            return replica.$search(text, {
                ...options,
                ...(types === undefined
                    ? {}
                    : {
                          types: types.map((type) => ObjectChannelServer.#object(replica, type)),
                      }),
            });
        }

        // follow the groups of one object type
        const object = ObjectChannelServer.#object(replica, send.type);

        return replica.$source.results(object, send.query);
    }

    /** Follow the rows of one object type on a node. */
    static #rows(
        send: Extract<Send, { readonly verb: "rows" }>,
        replica: ObjectReplica,
    ): Subscription<readonly FindResult[]> {
        const object = ObjectChannelServer.#object(replica, send.type);

        return replica.$source.rows(object, send.query);
    }

    /** Find a node's object type, refusing one it lacks. */
    static #object(replica: ObjectReplica, type: sync.ObjectTypeReference): ObjectType {
        const object = replica.$objects.value.find((each) => each.isTypeOf(type));
        if (object === undefined) {
            const { type: name } = type;
            throw new TypeError(`the replica of '${replica.$scope}' has no object '${name}'`);
        }

        return object;
    }

    /** Run a verb other than a stream with the node's remote. */
    static async #run(
        send: Extract<
            Send,
            {
                readonly verb:
                    | "request"
                    | "push"
                    | "apply"
                    | "call"
                    | "broadcast"
                    | "reconnect"
                    | "describe"
                    | "caller"
                    | "declarations"
                    | "types"
                    | "search";
            }
        >,
        remote: ObjectRemote,
    ): Promise<JsonValue> {
        // record a stream's moved parameters
        if (send.verb === "request") {
            await remote.request(send.subscription);

            return null;
        }
        // push mutations
        else if (send.verb === "push") {
            const { home, verb: _verb, ...push } = send;

            return schema.json().parse(await remote.push(home, push));
        }
        // apply pages at their target
        else if (send.verb === "apply") {
            return schema.json().parse(await remote.apply(send.subscription, send.pages));
        }
        // answer a reading call
        else if (send.verb === "call") {
            return remote.call(send.scope, send.call);
        }
        // open the sockets anew
        else if (send.verb === "reconnect") {
            await remote.reconnect();

            return null;
        }
        // describe the store
        else if (send.verb === "describe") {
            return await remote.describe(send.scope);
        }
        // read the verified caller
        else if (send.verb === "caller") {
            const { subject, actors, groups, contacts, grants, permissions } = await remote.caller(
                send.scope,
            );

            return { subject, actors, groups, contacts, grants, permissions };
        }
        // read a build's declarations
        else if (send.verb === "declarations") {
            const { scope, build, verb: _verb, ...kind } = send;

            return await remote.declarations(scope, build, kind);
        }
        // search on the server
        else if (send.verb === "search") {
            return await remote.search(send.request);
        }
        // describe object types
        else if (send.verb === "types") {
            return await remote.types(send.scope, send.request);
        }
        // send an event
        else {
            await remote.broadcast(send.scope, send.object, send.event);

            return null;
        }
    }
}

/** One party of a channel, with what it has open at the server. */
class ObjectChannelParty {
    /** The party's identifier. */
    readonly id: string;
    /** The channel to the party. */
    readonly #channel: Pick<Channel<ChannelFrame>, "notify">;
    /** The spans of what it is sent. */
    readonly #scope: TelemetryScope;
    /** The traces of its predictions. */
    readonly #telemetry: Environment["telemetry"];
    /** Watch for the party's end. */
    readonly #watchEnd: () => void;
    /** Whether the server watches for its end. */
    #isWatched = false;
    /** The upgrades to its types that run or failed, by scope and types. */
    readonly #upgrades = new Map<
        string,
        { readonly scope: string; readonly done: Promise<void> }
    >();
    /** Its types that a scope's replica may lack, by scope and type. */
    readonly #types = new Map<
        string,
        { readonly scope: string; readonly type: sync.ObjectTypeReference }
    >();
    /** The number of its sends the server is answering. */
    answers = 0;
    /** Its open mutations, by identifier. */
    readonly mutations = new Map<string, ChannelMutation>();
    /** How to delete each of its ephemeral objects, by type and identifier. */
    readonly #ephemerals = new Map<string, () => PromiseLike<unknown>>();
    /** The replicas it follows, each with its follows and how to stop listening to it. */
    readonly #replicas = new Map<DeviceReplica, { follows: number; readonly stop: () => void }>();
    /** What its follows read, until every replica it follows settled there. */
    #changes: Advance[] = [];
    /** Its predictions, sent after what they changed. */
    #predictions: Prediction[] = [];

    /** Open a party without anything open. */
    constructor(
        id: string,
        channel: Pick<Channel<ChannelFrame>, "notify">,
        scope: TelemetryScope,
        telemetry: Environment["telemetry"],
        watchEnd: () => void,
    ) {
        // take where it is sent
        this.id = id;
        this.#channel = channel;
        this.#scope = scope;
        this.#telemetry = telemetry;
        this.#watchEnd = watchEnd;
    }

    /** Whether the party has nothing open. */
    get isIdle(): boolean {
        return (
            this.answers === 0 &&
            this.#ephemerals.size === 0 &&
            this.#upgrades.size === 0 &&
            this.#types.size === 0
        );
    }

    /** Settle once a scope's node has the party's types, failing after a failed upgrade. */
    async ready(scope: string): Promise<void> {
        const upgrades = [...this.#upgrades.values()].filter((each) => each.scope === scope);
        await Promise.all(upgrades.map((each) => each.done));
    }

    /** Add types it reads a scope with. */
    add(scope: string, types: readonly sync.ObjectTypeReference[]): void {
        for (const type of types) {
            const key = canonicalize([scope, sync.ObjectTypeReference.key(type)]);
            this.#types.set(key, { scope, type });
        }
    }

    /** List its types that a scope's replica lacks. */
    lacking(scope: string, replica: DeviceReplica): sync.ObjectTypeReference[] {
        const known = replica.$objects.value;

        return [...this.#types.values()]
            .filter((each) => each.scope === scope)
            .map(({ type }) => type)
            .filter((type) => !known.some((each) => each.isTypeOf(type)));
    }

    /** Declare its types that a scope's replica lacks, without those its home lacks. */
    async declare(scope: string, replica: DeviceReplica): Promise<void> {
        // declare the lacking types for the scope
        const entries = [...this.#types].filter(([, each]) => each.scope === scope);
        const lacking = this.lacking(scope, replica);
        if (lacking.length > 0) {
            try {
                await replica.$declare(lacking);
            } catch (error) {
                // leave the types to the next read after another failure
                if (!ObjectError.is(error, "TYPE_NOT_FOUND")) {
                    this.#watch();
                    throw error;
                }
            }
        }

        // delete them once declared
        for (const [key] of entries) {
            this.#types.delete(key);
        }
    }

    /** Record a scope's upgrade to some of the party's types, until it is done. */
    async upgrade(
        scope: string,
        types: readonly ObjectDescription[],
        done: Promise<void>,
    ): Promise<void> {
        // record it in place of an earlier one to the same types
        const upgrade = { scope, done };
        const versions = types.map((each) => [ObjectDescription.key(each), each.package.version]);
        const key = canonicalize([scope, versions]);
        this.#upgrades.set(key, upgrade);

        // watch for the party's end once it fails
        try {
            await done;
        } catch (error) {
            this.#watch();
            throw error;
        }

        // delete it once done
        if (this.#upgrades.get(key) === upgrade) {
            this.#upgrades.delete(key);
        }
    }

    /** Watch for the party's end once. */
    #watch(): void {
        if (!this.#isWatched) {
            this.#isWatched = true;
            this.#watchEnd();
        }
    }

    /** Follow a read, sending each change with everything else its commit changed. */
    async follow<Value>(
        id: number,
        replica: DeviceReplica,
        live: Subscription<Value>,
        changes: (value: Value) => unknown,
        signal: AbortSignal,
    ): Promise<void> {
        // listen until the read ends or the party abandons it
        const release = this.#follow(replica);
        const ended = Promise.withResolvers<void>();
        let last: { readonly value: Value; readonly isComplete: boolean } | undefined;
        const stop = live.listen({
            next: ({ value, position, isComplete }) => {
                // skip a value the party has
                const isSame = last !== undefined && value === last.value;
                const change = isSame ? undefined : changes(value);
                if (change !== undefined || isComplete !== last?.isComplete) {
                    this.#changes.push({
                        id,
                        position,
                        isComplete,
                        ...(change === undefined ? {} : { value: change }),
                    });
                }
                last = { value, isComplete };
                this.#send();
            },
            error: ended.reject,
            complete: ended.resolve,
        });
        try {
            await abortable(ended.promise, signal);
        } finally {
            stop();
            this.#changes = this.#changes.filter((change) => change.id !== id);
            release();
            await live.close();
        }
    }

    /** Send a prediction of a replica after everything it changed for the party. */
    async predict(
        id: number,
        replica: DeviceReplica,
        predicted: { readonly value?: unknown },
    ): Promise<void> {
        // stand at the latest commit, at or past the prediction's own
        const position = await replica.$database.log.position();
        const { promise, resolve } = Promise.withResolvers<void>();
        const change = { id, position, isComplete: true, ...predicted };
        this.#predictions.push({ change, trace: this.#telemetry.context.active(), sent: resolve });
        this.#send();
        await promise;
    }

    /** Record an ephemeral object the party creates or deletes, deleted once the party ends. */
    record(
        replica: DeviceReplica,
        object: ObjectType,
        call: { readonly method: string; readonly input: JsonObject; readonly answer: unknown },
        actor: sync.Subject | undefined,
    ): void {
        // take calls creating and deleting one object of a type with a delete
        const kind = object.methods[call.method]?.kind;
        const isDeletable = object.methods["delete"]?.kind === "delete";
        if (!isDeletable || (kind !== "create" && kind !== "delete")) {
            return;
        }

        // read the object
        const { id } = EphemeralObject.parse(kind === "delete" ? call.input : call.answer);
        const key = `${sync.ObjectTypeReference.key(object.typeReference)}/${id}`;

        // forget one the party deletes
        if (kind === "delete") {
            this.#ephemerals.delete(key);
        }
        // record one it creates, watching for its end from the first
        else {
            this.#ephemerals.set(key, () =>
                replica.$call(
                    object,
                    "delete",
                    { id },
                    { id: sync.RequestId.create(replica.$environment), actor },
                ),
            );
            this.#watch();
        }
    }

    /** Delete the party's ephemeral objects, and forget its types and upgrades. */
    async close(signal: AbortSignal): Promise<void> {
        // forget its types and upgrades, and list its objects
        this.#types.clear();
        this.#upgrades.clear();
        const deletes = [...this.#ephemerals.values()].map(async (remove) => await remove());
        this.#ephemerals.clear();

        // delete them, except one the party's own last call deleted meanwhile
        for (const deleted of await Promise.allSettled(deletes)) {
            if (
                deleted.status === "rejected" &&
                !signal.aborted &&
                Failure.of(deleted.reason).reason !== "OBJECT_NOT_FOUND"
            ) {
                this.#scope.captureException(deleted.reason, { isEscaped: true });
            }
        }
    }

    /** Count a follow of a replica, listening to where it settles until the last ends. */
    #follow(replica: DeviceReplica): () => void {
        // count it
        const known = this.#replicas.get(replica);
        const entry = known ?? { follows: 0, stop: replica.$listen(() => this.#send()) };
        entry.follows += 1;
        this.#replicas.set(replica, entry);

        // count it out, letting the changes that waited for the replica go
        return () => {
            entry.follows -= 1;
            if (entry.follows === 0) {
                entry.stop();
                this.#replicas.delete(replica);
            }
            this.#send();
        };
    }

    /** Send what changed up to where every followed replica settled, in one frame. */
    #send(): void {
        // take the changes every replica passed
        const replicas = [...this.#replicas.keys()];
        const isSettled = ({ position }: Advance) =>
            replicas.every((replica) => replica.$isSettled(position.sequence));
        const changes = this.#changes.filter(isSettled);
        const predictions = this.#predictions.filter(({ change }) => isSettled(change));
        if (changes.length === 0 && predictions.length === 0) {
            return;
        }
        this.#changes = this.#changes.filter((change) => !changes.includes(change));
        this.#predictions = this.#predictions.filter((each) => !predictions.includes(each));

        // send the predictions after what they changed
        const all = [...changes, ...predictions.map(({ change }) => change)];
        const { context } = this.#telemetry;
        const sent = context.with(predictions[0]?.trace ?? context.active(), () =>
            this.#scope.span("destack.channel.value", { [ITEMS_ATTRIBUTE]: items(all) }, () =>
                this.#channel.notify({ kind: "advance", to: this.id, changes: all }),
            ),
        );
        sent.catch((error: unknown) => globalThis.reportError(error));
        for (const { sent: notify } of predictions) {
            notify();
        }
    }
}

/** Reduce a query's rows to their keys and the new or changed rows, none when unchanged. */
function rowChanges(): (rows: readonly FindResult[]) => RowChange | undefined {
    let sent:
        | { readonly order: readonly string[]; readonly rows: ReadonlyMap<string, string> }
        | undefined;

    return (found) => {
        // clone only the changed rows
        const order: string[] = [];
        const rows: JsonObject[] = [];
        const next = new Map<string, string>();
        for (const row of found) {
            const key = ObjectChannel.key(row);
            const json = JSON.stringify(row);
            order.push(key);
            next.set(key, json);
            if (sent?.rows.get(key) !== json) {
                rows.push(JsonValue.object(row));
            }
        }

        // send nothing for the same rows in the same order
        const isSame =
            sent !== undefined &&
            rows.length === 0 &&
            sent.order.length === order.length &&
            sent.order.every((key, index) => key === order[index]);
        sent = { order, rows: next };

        return isSame ? undefined : { order, rows };
    };
}

/** Reduce a followed value to itself when it changed, none when it equals the last one sent. */
function wholeChanges(): (value: unknown) => unknown {
    let sent: string | undefined;

    return (value) => {
        // send it unless it equals the last value sent
        const json = JSON.stringify(value);
        const isSame = json === sent;
        sent = json;

        return isSame ? undefined : value;
    };
}
