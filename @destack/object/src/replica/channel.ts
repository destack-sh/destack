import { Caller } from "@destack/access";
import { type Channel, Condition, LogPosition } from "@destack/db";
import { type Environment, Telemetry, abortable } from "@destack/environment";
import { Failure } from "@destack/error";
import {
    Digest,
    Format,
    type JsonObject,
    JsonValue,
    mapValues,
    present,
    schema,
} from "@destack/schema";
import { DeclarationName, graph, type Kind, PackageId } from "@destack/package";
import * as sync from "@destack/sync";
import { TelemetryScope } from "@destack/telemetry";
import { ObjectError } from "../error/error.ts";
import { traceCalls } from "../procedure/telemetry.ts";
import { type MutationContext, Submission, type Writer } from "../client/submission.ts";
import {
    SearchBoost,
    type SearchOptions,
    SearchRequest,
    SearchResult,
    SearchSort,
} from "../client/search.ts";
import { UndoEntry } from "../client/undo.ts";
import { Method } from "../method/method.ts";
import type { ObjectReplica } from "../client/replica.ts";
import { QuerySubject, Subscription } from "../client/query.ts";
import type { ObjectSource } from "../client/collection.ts";
import { ObjectType } from "../object/object.ts";
import type { FindResult } from "../query/item.ts";
import { ObjectConnectionState, type ObjectRemote, ObjectSync, type Push } from "./remote.ts";
import { Observable } from "../client/observable.ts";
import {
    ApplyResult,
    PermissionCheck,
    ObjectQueryInput,
    PushResult,
    StoreDescription,
} from "./replica.ts";
import { ObjectDescription } from "../object/description.ts";
import { OtlpSignal } from "@destack/telemetry/otlp";

/** The fields of a read a party sends the serving node, once or to follow. */
const READ = { scope: schema.string(), query: ObjectQueryInput };

/** An object type as the channel refers to it. */
const TYPE = schema.object({ package: schema.string(), object: schema.string() });

/** A call of an object type's method as the channel sends it. */
const CALL = {
    package: schema.string(),
    object: schema.string(),
    method: schema.string(),
    input: schema.jsonObject(),
};

/** How far a party's mutation came: new to every node, sent to one before, or predicted there. */
const MutationStage = schema.enum(["new", "sent", "predicted"]);
/** How far a party's mutation came. */
type MutationStage = schema.Infer<typeof MutationStage>;

/** The verbs a channel's parties send its serving node, one per remote verb. */
const Send = schema.discriminatedUnion("verb", [
    schema.object({ verb: schema.literal("stream"), subscription: sync.Subscription }),
    schema.object({ verb: schema.literal("request"), subscription: sync.Subscription }),
    schema.object({
        verb: schema.literal("push"),
        home: schema.string(),
        mutations: schema.array(sync.Mutation),
        writerId: schema.string().exactOptional(),
        chain: schema.array(schema.string()),
        origin: schema.string().exactOptional(),
    }),
    schema.object({
        verb: schema.literal("apply"),
        subscription: sync.Subscription,
        pages: schema.array(sync.Page),
    }),
    schema.object({ verb: schema.literal("call"), scope: schema.string(), call: sync.Call }),
    schema.object({
        verb: schema.literal("broadcast"),
        scope: schema.string(),
        object: sync.ObjectReference.omit({ scope: true }),
        event: schema.json(),
    }),
    schema.object({
        verb: schema.literal("declare"),
        scope: schema.string(),
        types: schema.array(sync.ObjectTypeReference),
        /** The keys of the types the party knows, which the answer does not describe. */
        known: schema.array(schema.string()),
    }),
    schema.object({ verb: schema.literal("reconnect") }),
    schema.object({ verb: schema.literal("describe"), scope: schema.string() }),
    schema.object({ verb: schema.literal("caller"), scope: schema.string() }),
    schema.object({
        verb: schema.literal("declarations"),
        scope: schema.string(),
        build: Digest,
        kind: DeclarationName,
        kindPackageId: PackageId,
    }),
    schema.object({
        verb: schema.literal("types"),
        scope: schema.string(),
        types: schema.array(sync.ObjectTypeReference).exactOptional(),
    }),
    schema.object({ verb: schema.literal("search"), request: SearchRequest }),

    // a node's reads and writes, answered by the serving node's client of the scope
    schema.object({ verb: schema.literal("rows"), ...READ }),
    schema.object({ verb: schema.literal("results"), ...READ }),
    schema.object({ verb: schema.literal("find"), ...READ }),
    schema.object({
        verb: schema.literal("get"),
        ...READ,
        references: schema.array(
            schema.object({ scope: schema.string().exactOptional(), id: schema.string() }),
        ),
    }),
    schema.object({ verb: schema.literal("measure"), ...READ }),
    schema.object({
        verb: schema.literal("hits"),
        scope: schema.string(),
        text: schema.string(),
        types: schema.array(TYPE).exactOptional(),
        limit: schema.number(),
        where: Condition.schema.exactOptional(),
        permission: schema.string().exactOptional(),
        typos: schema.enum(["correct", "keep"]).exactOptional(),
        sort: SearchSort.exactOptional(),
        includeArchived: schema.boolean().exactOptional(),
        includeDeleted: schema.boolean().exactOptional(),
        facets: schema.boolean().exactOptional(),
        boost: SearchBoost.exactOptional(),
    }),
    schema.object({
        verb: schema.literal("mutate"),
        scope: schema.string(),
        mutation: schema.string(),
        /** What the nodes before this one did with it. */
        stage: MutationStage,
        ...CALL,
    }),
    schema.object({ verb: schema.literal("ask"), scope: schema.string(), ...CALL }),
    schema.object({
        verb: schema.literal("mutation"),
        scope: schema.string(),
        mutation: schema.string(),
        /** What the nodes before this one did with it. */
        stage: MutationStage,
        /** The types of the calls a node before this one predicted. */
        types: schema.array(TYPE),
    }),
    schema.object({ verb: schema.literal("invoke"), mutation: schema.string(), ...CALL }),
    schema.object({ verb: schema.literal("commit"), mutation: schema.string() }),
    schema.object({ verb: schema.literal("cancel"), mutation: schema.string() }),
    schema.object({
        verb: schema.literal("check"),
        scope: schema.string(),
        check: PermissionCheck,
    }),
    schema.object({ verb: schema.literal("undo"), scope: schema.string() }),
    schema.object({ verb: schema.literal("redo"), scope: schema.string() }),
    schema.object({ verb: schema.literal("close"), scope: schema.string() }),
    schema.object({
        verb: schema.literal("latest"),
        scope: schema.string(),
        state: schema.enum(["done", "undone"]),
    }),
    schema.object({ verb: schema.literal("history"), scope: schema.string() }),
    schema.object({ verb: schema.literal("ready"), scope: schema.string() }),
    schema.object({
        verb: schema.literal("dismiss"),
        scope: schema.string(),
        mutation: schema.string(),
    }),
    schema.object({
        verb: schema.literal("retry"),
        scope: schema.string(),
        mutation: schema.string(),
    }),
    schema.object({ verb: schema.literal("chain"), scope: schema.string(), of: schema.string() }),

    // a party's telemetry, stored at the serving node until delivered
    schema.object({
        verb: schema.literal("export"),
        signal: schema.enum(OtlpSignal.all),
        body: schema.string(),
    }),
]);
/** A verb a party sends the serving node. */
export type Send = schema.Infer<typeof Send>;

/** A verb a party sends, narrowed to some by name. */
export type SendOf<Verb extends Send["verb"]> = Extract<Send, { readonly verb: Verb }>;

/** A frame that reads or changes objects, whose types its node declares first. */
export type ObjectSend = Extract<
    Send,
    {
        readonly verb:
            | "rows"
            | "results"
            | "hits"
            | "check"
            | "find"
            | "get"
            | "measure"
            | "mutate"
            | "mutation"
            | "ask";
    }
>;

/** A follow's or a prediction's position, with its value once changed. */
const Advance = schema.object({
    /** The number of its send. */
    id: schema.number().int(),
    /** The position it reached. */
    position: LogPosition,
    /** The new value, absent for the one it had. */
    value: schema.unknown().exactOptional(),
    /** Whether the value is whole, not rows or hits before every home answered. */
    isComplete: schema.boolean(),
});
/** A follow's or a prediction's position, with its value once changed. */
export type Advance = schema.Infer<typeof Advance>;

/** A frame between a channel's parties and the node serving them, as structured clones. */
export const ChannelFrame = schema.discriminatedUnion("kind", [
    // presence
    schema.object({ kind: schema.literal("probe") }),
    schema.object({
        kind: schema.literal("serving"),
        node: schema.string(),
        sync: ObjectSync,
    }),
    schema.object({ kind: schema.literal("stopped") }),

    // a party's sends
    schema.object({
        kind: schema.literal("send"),
        from: schema.string(),
        id: schema.number().int(),
        send: Send,
    }),
    schema.object({
        kind: schema.literal("abort"),
        from: schema.string(),
        id: schema.number().int(),
    }),

    // the node's answers
    schema.object({
        kind: schema.literal("page"),
        to: schema.string(),
        id: schema.number().int(),
        page: sync.Page,
    }),
    schema.object({
        kind: schema.literal("value"),
        to: schema.string(),
        id: schema.number().int(),
        value: schema.unknown(),
    }),
    schema.object({
        kind: schema.literal("advance"),
        to: schema.string(),
        changes: schema.array(Advance),
    }),
    schema.object({
        kind: schema.literal("answer"),
        to: schema.string(),
        id: schema.number().int(),
        value: schema.json(),
    }),
    schema.object({
        kind: schema.literal("fail"),
        to: schema.string(),
        id: schema.number().int(),
        failure: Failure,
    }),
]);
/** A frame between a channel's parties and the node serving them. */
export type ChannelFrame = schema.Infer<typeof ChannelFrame>;

/** A query's rows as a node sends them once, each a found object. */
const FOUND = schema.array(schema.record(schema.string(), schema.unknown()));

/** A followed query's change: its rows' keys in order, and the rows new or changed since. */
export const RowChange = schema.object({
    order: schema.array(schema.string()),
    rows: schema.array(schema.jsonObject()),
});
/** A followed query's change. */
export type RowChange = schema.Infer<typeof RowChange>;

/** The address of the frames the node serving a channel takes. */
export const NODE = "node";

/** The verbs a party sends again to the next node, a mutation under its identifier. */
const REPEATED: ReadonlySet<Send["verb"]> = new Set([
    "declare",
    "describe",
    "caller",
    "declarations",
    "types",
    "search",
    "rows",
    "results",
    "find",
    "get",
    "measure",
    "hits",
    "mutate",
    "mutation",
    "check",
    "latest",
    "history",
    "ready",
    "chain",
]);

/** The decoder of the parties' OTLP/JSON exports, which travel as text. */
const DECODER = new TextDecoder();

/** The address of the node's frames every party takes: whether it serves. */
const PARTIES = "parties";

/** The types a node declares for a party. */
export const DeclareAnswer = schema.object({
    /** The declared types, with their packages' types and their references. */
    types: schema.array(sync.ObjectTypeReference),
    /** The descriptions of those the party lacks. */
    descriptions: schema.array(ObjectDescription),
});
/** The types a node declares for a party. */
export type DeclareAnswer = schema.Infer<typeof DeclareAnswer>;

/** The format of a channel's frames, which a tab and a device worker of another build refuse. */
export const CHANNEL_FORMAT = new Format("@destack/object", "channel", { current: 19, oldest: 19 });

/** A frame on the channel with its format, address, W3C trace headers, and whether to trace it. */
export const ChannelEnvelope = schema.object({
    format: schema.unknown(),
    to: schema.string(),
    trace: schema.record(schema.string(), schema.string()),
    isTraced: schema.boolean(),
    frame: schema.unknown(),
});

/** An envelope's format and address, which every format shares, ignoring its other fields. */
const ChannelEnvelopeAddress = ChannelEnvelope.pick({ format: true, to: true }).loose();
/** The party and number of a send, read from a frame the node refuses. */
const ChannelSendAddress = schema
    .object({ kind: schema.literal("send"), from: schema.string(), id: schema.number().int() })
    .loose();

/** An open send of a party: its pages, then its answer or failure. */
interface OpenSend {
    /** The verb sent. */
    readonly send: Send;
    /** Write the verb for the next node, as the node before it ends. */
    readonly repeat: () => Send;
    /** Take a page of a stream. */
    readonly page: (page: sync.Page) => void;
    /** Take a value before the answer: a read's items, or a mutation's opening. */
    readonly value: (value: unknown) => void;
    /** Take a follow's or a prediction's position, with its value once changed. */
    readonly advance: (advance: Advance) => void;
    /** Take the answer, a stream's end. */
    readonly answer: (value: JsonValue) => void;
    /** Take the failure, or the reason its signal aborted. */
    readonly fail: (reason: unknown) => void;
    /** Take the refusal of a later build's node. */
    readonly refuse: (error: unknown) => void;
}

/** The RPC system of a channel's calls, as OpenTelemetry's `rpc.system.name` reports it. */
export const CHANNEL_SYSTEM = "destack.channel";

/** The span attribute with a received frame's kind. */
const FRAME_ATTRIBUTE = "destack.channel.frame";

/** The span attribute with the items a value frame sends, one for a value of another shape. */
export const ITEMS_ATTRIBUTE = "destack.channel.items";

/** A node reached over a channel of one origin, such as a device from its tabs. */
export class ObjectChannel implements ObjectRemote {
    /** The channel the frames travel on. */
    readonly #channel: Channel<ChannelFrame>;
    /** This party, such as one tab. */
    readonly party: string;
    /** The next send's number. */
    #next = 0;
    /** The open sends, by number. */
    readonly #open = new Map<number, OpenSend>();
    /** The undo listeners of each scope, told of each mutation as this side names it. */
    readonly #listeners = new Map<string, Set<(mutation: string) => void>>();
    /** The predictions of each scope's mutations, which its undo stack waits for. */
    readonly #queued = new Map<string, Promise<unknown>>();
    /** The node serving the channel, absent while none does, as the base keeps it. */
    #node: string | undefined;
    /** Settles once a node serves the channel, renewed each time it stops, as the base keeps it. */
    #serving = Promise.withResolvers<void>();
    /** Ends the channel once a later build serves it, shared by the parties. */
    readonly #refusal: AbortController;
    /** Aborts with the error once a later build serves the channel, shared by the parties. */
    readonly end: AbortSignal;
    /** The party whose channel this one shares, absent for the party that joined the channel. */
    readonly #base: ObjectChannel | undefined;
    /** The parties sharing this one's channel, by party, which its listener hands their frames. */
    readonly #parties = new Map<string, ObjectChannel>();
    /** The scope parent chains cached across shared parties, by scope and target. */
    readonly #chains = new Map<string, Promise<readonly string[]>>();
    /** The scopes whose replica is ready across shared parties, cleared when the node stops. */
    readonly #ready = new Map<string, Promise<void>>();
    /** The content-addressed build declarations cached across shared parties, by build and kind. */
    readonly #declarations = new Map<string, Promise<graph.Declaration[]>>();
    /** The origin's declaration cache handle, opened once per channel when available. */
    #declarationCache: Promise<DeclarationCache | undefined> | undefined;
    /** Trace this party's calls: a span and a duration each. */
    readonly #trace: ReturnType<typeof traceCalls>;
    /** The environment the party runs in, whose randomness names its mutations. */
    readonly #environment: Environment;
    /** Never aborts: a channel's node does not move. */
    readonly moves = new AbortController().signal;
    /** The serving node's connection, connecting until a node serves, shared by the parties. */
    readonly connection: Observable<ObjectConnectionState>;
    /** The serving node's sync, connecting until a node serves, shared by the parties. */
    readonly sync: Observable<ObjectSync>;

    /** Join a channel as one party, or share another party's, in an environment. */
    constructor(
        channel: Channel<unknown> | { readonly base: ObjectChannel },
        party: string,
        environment: Environment,
    ) {
        // take the party and its calls' spans
        this.party = party;
        this.#trace = traceCalls("client", CHANNEL_SYSTEM, environment);
        this.#environment = environment;

        // share another party's channel, whose listener hands this one its frames
        if ("base" in channel) {
            this.#base = channel.base;
            this.#channel = channel.base.#channel;
            this.connection = channel.base.connection;
            this.sync = channel.base.sync;
            this.#refusal = channel.base.#refusal;
        }
        // else listen for every party sharing the channel, then ask whether a node serves
        else {
            this.#base = undefined;
            this.connection = new Observable<ObjectConnectionState>(
                ObjectConnectionState.connecting,
            );
            this.sync = new Observable<ObjectSync>(ObjectSync.connecting);
            this.#refusal = new AbortController();
            this.#channel = ObjectChannel.propagate(
                channel,
                (to) => to === party || to === PARTIES || this.#parties.has(to),
                (error) => {
                    // refuse a later build's node, and report it
                    if (ObjectError.is(error, "BUILD_CONFLICT")) {
                        this.refuse(error);
                    }
                    // fail at a node of no channel format, and report it
                    else {
                        this.fail(error);
                    }
                    globalThis.reportError(error);
                },
                TelemetryScope.of(import.meta.destack.package, environment.telemetry),
                environment.telemetry,
            );
            this.#channel.listen({ receive: (frame) => this.#route(frame) });
            this.#channel.notify({ kind: "probe" });
        }
        this.end = this.#refusal.signal;
    }

    /** Read the lock a party has on its origin until it ends. */
    static lock(party: string): string {
        return `destack:party:${party}`;
    }

    /** Open another party over this one's channel, with sends of its own. */
    at(): ObjectChannel {
        // open it over the channel's joining party, which lists it
        const base = this.#base ?? this;
        const party = new ObjectChannel(
            { base },
            sync.RequestId.create(this.#environment),
            this.#environment,
        );
        base.#parties.set(party.party, party);

        return party;
    }

    /** Wait until a node answers on a channel. */
    static async probe(
        channel: Channel<unknown>,
        environment: Environment,
        signal: AbortSignal,
    ): Promise<void> {
        // join the channel, which asks for its node, until one answers
        const party = new ObjectChannel(channel, sync.RequestId.create(environment), environment);
        try {
            await abortable(party.#serving.promise, signal);
        } finally {
            await party.close();
        }
    }

    /** Stream a replica's pages from the node. */
    async *stream(subscription: sync.Subscription, signal: AbortSignal): AsyncGenerator<sync.Page> {
        yield* this.#iterate({ verb: "stream", subscription }, signal, (take) => ({ page: take }));
    }

    /** Record a subscription's moved parameters at the node streaming it. */
    async request(subscription: sync.Subscription): Promise<void> {
        await this.#send({ verb: "request", subscription });
    }

    /** Apply pages at their target's home through the node, as the node's principal. */
    async apply(
        subscription: sync.Subscription,
        pages: readonly sync.Page[],
    ): Promise<ApplyResult> {
        const answer = await this.#send({ verb: "apply", subscription, pages: [...pages] });

        return ApplyResult.parse(answer);
    }

    /** Push one home's mutations through the node, which forwards them to their home. */
    async push(home: string, push: Push, signal?: AbortSignal): Promise<PushResult> {
        const { mutations, writerId, chain, origin } = push;
        const answer = await this.#send(
            {
                verb: "push",
                home,
                mutations: [...mutations],
                ...(writerId === undefined ? {} : { writerId }),
                chain: [...chain],
                ...(origin === undefined ? {} : { origin }),
            },
            signal === undefined ? {} : { signal },
        );

        return PushResult.parse(answer);
    }

    /** Declare more object types at the node, which describes those the party does not know. */
    async declare(
        scope: string,
        types: readonly sync.ObjectTypeReference[],
        known: readonly string[],
    ): Promise<DeclareAnswer> {
        const answer = await this.#send({
            verb: "declare",
            scope,
            types: [...types],
            known: [...known],
        });

        return DeclareAnswer.parse(answer);
    }

    /** Search a scope on the node's server. */
    async search(request: SearchRequest, signal?: AbortSignal): Promise<SearchResult> {
        const answer = await this.#send(
            { verb: "search", request },
            signal === undefined ? {} : { signal },
        );

        return SearchResult.parse(answer);
    }

    /** Answer a reading call at the node. */
    call(scope: string, call: sync.Call): Promise<JsonValue> {
        return this.#send({ verb: "call", scope, call });
    }

    /** Open the node's sockets anew at their next calls, as the caller's session is now. */
    async reconnect(): Promise<void> {
        await this.#send({ verb: "reconnect" });
    }

    /** Describe the store the node reaches: its packages with their builds. */
    async describe(scope: string, signal?: AbortSignal): Promise<StoreDescription> {
        const answer = await this.#send(
            { verb: "describe", scope },
            signal === undefined ? {} : { signal },
        );

        return StoreDescription.parse(answer);
    }

    /** Read the caller the store the node reaches verified. */
    async caller(scope: string, signal?: AbortSignal): Promise<Caller> {
        const answer = await this.#send(
            { verb: "caller", scope },
            signal === undefined ? {} : { signal },
        );

        return Caller.schema.parse(answer);
    }

    /** Read a build's declarations of a kind at the store the node reaches. */
    declarations(
        scope: string,
        build: Digest,
        kind: Kind["identity"],
        signal?: AbortSignal,
    ): Promise<graph.Declaration[]> {
        // reuse content-addressed declarations from memory, then the Cache API, then the node
        const base = this.#base ?? this;
        const key = `${build}\0${kind.kindPackageId}\0${kind.kind}`;
        const cached = base.#declarations.get(key);
        if (cached !== undefined) {
            return cached;
        }
        const pending = (async () => {
            // check the origin's Cache API directly to avoid a worker round-trip on warm loads
            const cacheKey = `https://destack.internal/declarations/${build}/${kind.kindPackageId}/${kind.kind}`;
            const cache = await (base.#declarationCache ??= openDeclarationCache());
            const hit = cache === undefined ? undefined : await cache.match(cacheKey);
            if (hit !== undefined) {
                return schema.array(graph.Declaration).parse(await hit.json());
            }
            const answer = await this.#send(
                { verb: "declarations", scope, build, ...kind },
                signal === undefined ? {} : { signal },
            );
            const loaded = schema.array(graph.Declaration).parse(answer);
            if (cache !== undefined) {
                await cache.put(
                    cacheKey,
                    new Response(JSON.stringify(loaded), {
                        headers: { "content-type": "application/json" },
                    }),
                );
            }

            return loaded;
        })().catch((error: unknown) => {
            if (base.#declarations.get(key) === pending) {
                base.#declarations.delete(key);
            }
            throw error;
        });
        base.#declarations.set(key, pending);

        return pending;
    }

    /** Describe object types the store the node reaches serves, every one when given none. */
    async types(
        scope: string,
        types?: readonly sync.ObjectTypeReference[],
        signal?: AbortSignal,
    ): Promise<ObjectDescription[]> {
        const answer = await this.#send(
            { verb: "types", scope, ...(types === undefined ? {} : { types: [...types] }) },
            signal === undefined ? {} : { signal },
        );

        return schema.array(ObjectDescription).parse(answer);
    }

    /** Read queries of one scope once or live at the node, which selects and nests the objects. */
    reads(scope: string): Omit<ObjectSource, "call" | "ask" | "upload"> {
        const groups = schema.array(sync.AggregateGroup);

        return {
            connection: this.connection,
            find: (object, query) =>
                this.#found({ verb: "find", scope, query: ObjectChannel.#whole(object, query) }),
            get: (object, query, references) =>
                this.#found({
                    verb: "get",
                    scope,
                    query: ObjectChannel.#whole(object, query),
                    // send each reference's address alone, as callers pass whole references
                    references: references.map(({ scope: at, id }) =>
                        at === undefined ? { id } : { scope: at, id },
                    ),
                }),
            measure: async (object, query) =>
                groups.parse(
                    await this.#once({
                        verb: "measure",
                        scope,
                        query: ObjectChannel.#whole(object, query),
                    }),
                ),
            rows: (object, query) =>
                this.#live(
                    ObjectChannel.#read("rows", scope, object, query),
                    ObjectChannel.#applied(),
                ),
            results: (object, query) =>
                this.#live(ObjectChannel.#read("results", scope, object, query), (value) =>
                    groups.parse(value),
                ),
            check: (_object, check) =>
                this.#live({ verb: "check", scope, check }, (value) =>
                    schema.boolean().parse(value),
                ),
        };
    }

    /** Read objects once at the node, each as the node selected and nested it. */
    async #found(send: Send): Promise<readonly FindResult[]> {
        const rows = FOUND.parse(await this.#once(send));

        return rows.map((row) =>
            mapValues<Readonly<Record<string, unknown>>, FindResult>(row, (field) => field),
        );
    }

    /** Send a read once, taking the value the node sends before it ends. */
    async #once(send: Send): Promise<unknown> {
        const { promise, resolve } = Promise.withResolvers<unknown>();
        await this.#send(send, { value: resolve });

        return await promise;
    }

    /** Call an object type's mutating method at the node, predicted there first. */
    mutate(
        scope: string,
        object: ObjectType,
        method: string,
        input: JsonObject,
        mutation = sync.RequestId.create(this.#environment),
    ): Submission<unknown> {
        // tell the scope's undo listeners of a mutation the node queues
        const predicted = Promise.withResolvers<unknown>();
        if (object.storage !== "ephemeral" && object.storage !== "local") {
            this.#queue(scope, mutation, predicted.promise);
        }

        // take the node's prediction, then the home's answer
        const send = {
            verb: "mutate",
            scope,
            mutation,
            stage: "new",
            package: object.package.id,
            object: object.name,
            method,
            input: object.generateIds(method, input, this.#environment),
        } as const;
        let advanced: Advance | undefined;
        const answered = this.#send(send, {
            advance: (advance) => {
                // resolve the prediction, which comes after the follows it changed
                advanced ??= advance;
                predicted.resolve(advance.value);
            },
            repeat: () => ({ ...send, stage: advanced === undefined ? "sent" : "predicted" }),
        }).then((answer) => {
            // take the prediction for an answer only an ended node had, and the answer for a prediction
            const value = answer ?? advanced?.value ?? null;
            if (advanced === undefined) {
                predicted.resolve(value);
            }

            return value;
        });

        // fail the prediction with a failure before it
        answered.catch((error: unknown) => predicted.reject(error));

        return new Submission(predicted.promise, answered);
    }

    /** Call an object type's method that reads at its home, through the node. */
    ask(scope: string, object: ObjectType, method: string, input: JsonObject): Promise<unknown> {
        return this.#send({
            verb: "ask",
            scope,
            package: object.package.id,
            object: object.name,
            method,
            input,
        });
    }

    /** Predict several calls at the node as one mutation, the run itself staying here. */
    mutation<Value>(
        scope: string,
        run: (mutation: MutationContext) => Promise<Value>,
        id = sync.RequestId.create(this.#environment),
    ): Submission<Value> {
        // tell the scope's undo listeners of the mutation at once
        const predictedThere = Promise.withResolvers<void>();
        this.#queue(scope, id, predictedThere.promise);
        const calls: SendOf<"invoke">[] = [];
        let opened = Promise.withResolvers<void>();
        let stage: MutationStage = "sent";
        let end: SendOf<"commit" | "cancel"> | undefined;
        const settled = this.#send(
            { verb: "mutation", scope, mutation: id, stage: "new", types: [] },
            {
                // open for invokes, then predicted after the follows the prediction changed
                value: (signal) => {
                    schema.literal("open").parse(signal);
                    const opening = opened;
                    open().then(opening.resolve, (error: unknown) => {
                        // leave a node that ended to the next, and fail with the call that fails again
                        if (opening === opened) {
                            opening.reject(error);
                            predictedThere.reject(error);
                            this.#send({ verb: "cancel", mutation: id }).catch(() => undefined);
                        }
                    });
                },
                advance: () => {
                    stage = "predicted";
                    predictedThere.resolve();
                },
                // open it again at the next node, with the types its calls need
                repeat: () => {
                    // let the waiting verbs wait for the next opening
                    const before = opened;
                    opened = Promise.withResolvers<void>();
                    opened.promise.catch(() => undefined);
                    before.resolve();

                    return {
                        verb: "mutation",
                        scope,
                        mutation: id,
                        stage,
                        types: calls.map((call) => ({
                            package: call.package,
                            object: call.object,
                        })),
                    };
                },
            },
        );
        opened.promise.catch(() => undefined);
        settled.then(
            () => predictedThere.resolve(),
            (error: unknown) => {
                opened.reject(error);
                predictedThere.reject(error);
            },
        );

        // repeat at the next node what the nodes before it predicted
        const open = async () => {
            for (const call of calls.slice()) {
                await this.#send(call);
            }
            if (end !== undefined) {
                await this.#send(end);
            }
        };

        // wait until the node serving now opened it
        const entered = async () => {
            for (;;) {
                const opening = opened;
                await opening.promise;
                if (opening === opened) {
                    return opening;
                }
            }
        };

        // send a verb into the open mutation, again once the next node opened it
        const enter = async (send: Send): Promise<JsonValue> => {
            // try at each node in turn
            for (;;) {
                const opening = await entered();
                try {
                    return await this.#send(send);
                } catch (error) {
                    if (opening === opened) {
                        throw error;
                    }
                }
            }
        };

        // invoke each call at the node, then commit, or cancel once the run fails
        const invoke = async (object: ObjectType, method: string, input: JsonObject) => {
            // keep the call for the next node once predicted
            const call: SendOf<"invoke"> = {
                verb: "invoke",
                mutation: id,
                package: object.package.id,
                object: object.name,
                method,
                input: object.generateIds(method, input, this.#environment),
            };
            const value = await enter(call);
            calls.push(call);

            return value;
        };
        const collection = <Object extends ObjectType>(object: Object): Writer<Object> =>
            mapValues<Readonly<Record<string, Method>>, Writer<Object>>(
                ObjectChannel.#mutating(object),
                (_method, name) => (input: JsonObject) => invoke(object, name, input),
            );
        const predicted = (async () => {
            // run once the mutation opens, keeping the run's result
            await entered();
            let result: Value;
            try {
                result = await run({ collection, call: invoke });
            } catch (error) {
                const cancel: SendOf<"commit" | "cancel"> = { verb: "cancel", mutation: id };
                await enter(cancel);
                end = cancel;
                throw error;
            }

            // commit it, which a prediction an ended node queued did
            const commit: SendOf<"commit" | "cancel"> = { verb: "commit", mutation: id };
            const committed = enter(commit).then(() => {
                end = commit;
            });
            await Promise.race([committed, predictedThere.promise]);
            await predictedThere.promise;

            return result;
        })();

        // answer the run's result once the home settles the mutation
        const answered = Promise.all([predicted, settled]).then(([result]) => result);

        return new Submission(predicted, answered);
    }

    /** Read a scope's chain at a scope's node. */
    chain(scope: string, of: string): Promise<readonly string[]> {
        // reuse a scope's complete parent chain across every party sharing this channel
        const base = this.#base ?? this;
        const key = `${scope}\0${of}`;
        const cached = base.#chains.get(key);
        if (cached !== undefined) {
            return cached;
        }
        const pending = this.#send({ verb: "chain", scope, of })
            .then((answer) => {
                const chain = schema.array(schema.string()).parse(answer);
                if (chain.at(-1) !== sync.Scope.universe.id && base.#chains.get(key) === pending) {
                    base.#chains.delete(key);
                }

                return chain;
            })
            .catch((error: unknown) => {
                if (base.#chains.get(key) === pending) {
                    base.#chains.delete(key);
                }
                throw error;
            });
        base.#chains.set(key, pending);

        return pending;
    }

    /** Remove a refused or a failing change at the scope's node once its person dismisses it. */
    async dismiss(scope: string, mutation: string): Promise<void> {
        await this.#send({ verb: "dismiss", scope, mutation });
    }

    /** Push a failing change of the scope's node again, or a refused one as a new change. */
    async retry(scope: string, mutation: string): Promise<void> {
        await this.#send({ verb: "retry", scope, mutation });
    }

    /** Store an OTLP/JSON export at the node until it delivers it. */
    async export(signal: OtlpSignal, body: Uint8Array): Promise<void> {
        await this.#send({ verb: "export", signal, body: DECODER.decode(body) });
    }

    /** Settle once the scope's node has the caller's access rows. */
    ready(scope: string): Promise<void> {
        // reuse a scope's readiness across every party sharing this channel until the node stops
        const base = this.#base ?? this;
        const cached = base.#ready.get(scope);
        if (cached !== undefined) {
            return cached;
        }
        const pending = this.#send({ verb: "ready", scope })
            .then(() => undefined)
            .catch((error: unknown) => {
                if (base.#ready.get(scope) === pending) {
                    base.#ready.delete(scope);
                }
                throw error;
            });
        base.#ready.set(scope, pending);

        return pending;
    }

    /** The person's undo and redo at the node, for one scope. */
    undoStack(scope: string): ObjectReplica["$undoStack"] {
        // undo or redo, taking the prediction first
        const toggle = (verb: "undo" | "redo"): Submission<boolean> => {
            // take the prediction once the party's follows show it, the home's answer from its answer
            const predicted = Promise.withResolvers<boolean>();
            const answered = this.#settled(scope)
                .then(() =>
                    this.#send(
                        { verb, scope },
                        {
                            advance: (advance) =>
                                predicted.resolve(schema.boolean().parse(advance.value)),
                        },
                    ),
                )
                .then((value) => schema.boolean().parse(value));
            answered.catch((error: unknown) => predicted.reject(error));

            return new Submission(predicted.promise, answered);
        };
        const history = schema.object({
            canUndo: schema.boolean(),
            canRedo: schema.boolean(),
            groups: schema.array(schema.string()),
        });
        const iterate = this.#iterate.bind(this);

        return {
            undo: () => toggle("undo"),
            redo: () => toggle("redo"),
            close: async () => {
                await this.#send({ verb: "close", scope });
            },
            latest: async (state) => {
                await this.#settled(scope);
                const entry = await this.#send({ verb: "latest", scope, state });

                return entry === null ? undefined : UndoEntry.parse(entry);
            },
            // end with the channel too, whose follows stay at their last value
            watch: (signal) =>
                iterate(
                    { verb: "history", scope },
                    AbortSignal.any([signal, this.end]),
                    (take) => ({ value: (value) => take(history.parse(value)) }),
                ),
            listen: (listener) => {
                const listeners = this.#listeners.get(scope) ?? new Set();
                this.#listeners.set(scope, listeners.add(listener));

                return () => void listeners.delete(listener);
            },
        };
    }

    /** Order a scope's undo stack after a mutation the node queues, and tell its listeners. */
    #queue(scope: string, mutation: string, predicted: Promise<unknown>): void {
        // read and toggle the stack only once the prediction joined it, failed or not
        const settled = predicted.catch(() => undefined);
        this.#queued.set(scope, Promise.all([this.#settled(scope), settled]));

        // tell the listeners
        for (const listener of this.#listeners.get(scope) ?? []) {
            listener(mutation);
        }
    }

    /** Settle once the scope's mutations queued so far are predicted. */
    async #settled(scope: string): Promise<void> {
        await this.#queued.get(scope);
    }

    /** Yield a send's pages or values in order until it ends or aborts, rethrowing its failure. */
    async *#iterate<Value>(
        send: Send,
        signal: AbortSignal,
        receive: (take: (value: Value) => void) => {
            readonly page?: (page: sync.Page) => void;
            readonly value?: (value: unknown) => void;
        },
    ): AsyncGenerator<Value> {
        // queue what arrives, ending at the answer
        const taken: Value[] = [];
        let ended: { readonly error?: Error } | undefined;
        let wake: (() => void) | undefined;
        const take = (value: Value) => {
            taken.push(value);
            wake?.();
        };
        const sent = this.#send(send, { signal, ...receive(take) });
        sent.then(
            () => {
                ended = {};
                wake?.();
            },
            (error: unknown) => {
                // end at the caller's own abort, as every watch does, else keep the failure
                if (signal.aborted && error === signal.reason) {
                    ended = {};
                } else {
                    ended = { error: error instanceof Error ? error : new Error(String(error)) };
                }
                wake?.();
            },
        );

        // yield in order, waiting while nothing is left
        while (true) {
            const next = taken.shift();
            if (next !== undefined) {
                yield next;
            } else if (ended?.error !== undefined) {
                throw ended.error;
            } else if (ended !== undefined) {
                return;
            } else {
                const { promise, resolve } = Promise.withResolvers<void>();
                wake = resolve;
                await promise;
            }
        }
    }

    /** List an object type's routed mutating methods. */
    static #mutating(object: ObjectType): Readonly<Record<string, Method>> {
        return Object.fromEntries(
            Object.entries(object.methods).filter(
                ([, method]) => method.mutates && Method.isRouted(method),
            ),
        );
    }

    /** Follow a search of one scope at the node. */
    hits(scope: string, text: string, options: SearchOptions): Subscription<SearchResult> {
        // refer to each type by package and name
        const { types, ...rest } = options;
        const send: Send = {
            verb: "hits",
            scope,
            text,
            ...(types === undefined
                ? {}
                : {
                      types: types.map((type) => ({ package: type.package.id, object: type.name })),
                  }),
            ...rest,
        };

        return this.#live(send, (value) => SearchResult.parse(value));
    }

    /** Describe a read of one object type at the node. */
    static #read(
        verb: "rows" | "results",
        scope: string,
        object: ObjectType,
        query: Omit<ObjectQueryInput, "object" | "package">,
    ): Send {
        return {
            verb,
            scope,
            query: ObjectChannel.#whole(object, query),
        };
    }

    /** Write a query of an object type in its whole form. */
    static #whole(
        object: ObjectType,
        query: Omit<ObjectQueryInput, "object" | "package">,
    ): ObjectQueryInput {
        return ObjectQueryInput.parse({
            object: object.name,
            package: object.package.id,
            ...query,
        });
    }

    /** Follow a send at the node, giving each value to its observers before its position. */
    #live<Value>(send: Send, parse: (value: unknown) => Value): Subscription<Value> {
        // take each position the node sends with its changed value, a complete one making the query ready
        const closing = new AbortController();
        const first = Promise.withResolvers<void>();
        const subject = new QuerySubject<Value>();
        const sent = this.#send(send, {
            signal: closing.signal,
            advance: (advance) => {
                // give the value to the observers
                const value =
                    "value" in advance
                        ? parse(advance.value)
                        : present(subject.latest, "the query's value").value;
                subject.next({
                    value,
                    position: advance.position,
                    isComplete: advance.isComplete,
                });
                if (advance.isComplete) {
                    first.resolve();
                }
            },
            refuse: (error) => {
                // fail readiness, and the observers without a value
                first.reject(error);
                if (subject.latest === undefined) {
                    subject.error(error);
                }
            },
        });

        // fail readiness and the observers when the node refuses the query, unless closed
        sent.then(
            () => subject.complete(),
            (error: unknown) => {
                if (!closing.signal.aborted) {
                    first.reject(error);
                    subject.error(error);
                }
            },
        );
        first.promise.catch(() => {});

        return {
            ready: first.promise,
            read: async () => {
                await first.promise;

                return present(subject.latest, "the query's value").value;
            },
            latest: () => subject.latest,
            listen: (observer) => subject.listen(observer),
            close: async () => {
                closing.abort();
                await sent.catch(() => {});
            },
        };
    }

    /** Send an unstored event to an object's readers through the node. */
    async broadcast(
        scope: string,
        object: Omit<sync.ObjectReference, "scope">,
        event: JsonValue,
    ): Promise<void> {
        await this.#send({ verb: "broadcast", scope, object, event });
    }

    /** Follow no moves: a channel's node does not move. */
    redirect(): boolean {
        return false;
    }

    /** Leave the channel, abandoning the open sends at the node and failing them here. */
    async close(): Promise<void> {
        // cancel the party's sends, as their owner leaving
        const left = new DOMException("the party left the channel", "AbortError");
        const parties = this.#base === undefined ? [this, ...this.#parties.values()] : [this];
        for (const party of parties) {
            for (const id of party.#open.keys()) {
                party.#abandon(id, left);
            }
        }

        // leave a shared channel to the party that joined it
        if (this.#base !== undefined) {
            this.#base.#parties.delete(this.party);
        }
        // else close it with every party sharing it
        else {
            this.#parties.clear();
            await this.#channel.close();
        }
    }

    /** Abandon an open send at the node and fail it here, once. */
    #abandon(id: number, reason: unknown): void {
        // take the send, which is gone once abandoned
        const open = this.#open.get(id);
        if (open === undefined) {
            return;
        }
        this.#open.delete(id);

        // tell the node, then fail it
        this.#channel.notify({ kind: "abort", from: this.party, id });
        open.fail(reason);
    }

    /** Hand what the node sent to its open send, abandoning the send when its handler fails. */
    #take(id: number, take: (open: OpenSend) => void): void {
        const open = this.#open.get(id);
        try {
            if (open !== undefined) {
                take(open);
            }
        } catch (error) {
            this.#abandon(id, error);
        }
    }

    /** Send a verb once the node serves, answering its answer until a signal aborts. */
    async #send(
        send: Send,
        options: {
            /** Abandons the send. */
            readonly signal?: AbortSignal;
            /** Take a page of a stream. */
            readonly page?: (page: sync.Page) => void;
            /** Take a value before the answer. */
            readonly value?: (value: unknown) => void;
            /** Take a follow's or a prediction's position. */
            readonly advance?: (advance: Advance) => void;
            /** Take the refusal of a later build's node, failing by default. */
            readonly refuse?: (error: unknown) => void;
            /** Write the verb for the next node, the same by default. */
            readonly repeat?: () => Send;
        } = {},
    ): Promise<JsonValue> {
        // wait for the node unless abandoned first, then number the send
        const { signal, page = () => {}, value = () => {}, advance = () => {} } = options;
        const base = this.#base ?? this;
        await (signal === undefined
            ? base.#serving.promise
            : abortable(base.#serving.promise, signal));
        const id = this.#next;
        this.#next += 1;
        const answered = Promise.withResolvers<JsonValue>();
        this.#open.set(id, {
            send,
            repeat: options.repeat ?? (() => send),
            page,
            value,
            advance,
            answer: answered.resolve,
            fail: answered.reject,
            refuse: options.refuse ?? answered.reject,
        });

        // abandon it once its signal aborts
        const abandon = () => this.#abandon(id, signal?.reason);
        signal?.addEventListener("abort", abandon, { once: true });

        // send it and wait for its answer, in the call's span, which its abandon cancels
        try {
            return await this.#trace(
                [send.verb],
                () => {
                    this.#channel.notify({ kind: "send", from: this.party, id, send });

                    return answered.promise;
                },
                { signal },
            );
        } finally {
            this.#open.delete(id);
            signal?.removeEventListener("abort", abandon);
        }
    }

    /** Take the node's presence for every party, or hand an answer to the party it answers. */
    #route(frame: ChannelFrame): void {
        // skip every frame once a later build serves
        if (this.end.aborted) {
            return;
        }

        // take a serving node, ending the sends of the one it replaces
        if (frame.kind === "serving") {
            const isNew = this.#node !== frame.node;
            if (isNew && this.#node !== undefined) {
                this.#stop("replaced");
            }
            this.#serve(frame, isNew);
        }
        // end a stopped node's sends
        else if (frame.kind === "stopped") {
            this.#stop("stopped");
        }
        // hand an answer to the party it answers
        else if ("to" in frame) {
            const party = this.#parties.get(frame.to) ?? this;
            party.#receive(frame);
        }
    }

    /** Fail every party's open sends, and the later ones until a node serves. */
    fail(error: unknown): void {
        this.#leave(error, (open) => open.fail(error));
    }

    /** Fail every party's sends at a later build's node for good, except the values of follows. */
    refuse(error: unknown): void {
        this.#refusal.abort(error);
        this.#leave(error, (open) => open.refuse(error));
    }

    /** End every party's open sends, and fail the later ones until a node serves. */
    #leave(error: unknown, end: (open: OpenSend) => void): void {
        // leave the node, and fail the waiting and later sends at the joining party
        const base = this.#base ?? this;
        base.#node = undefined;
        base.#ready.clear();
        base.#serving.reject(error);
        base.#serving = Promise.withResolvers<void>();
        base.#serving.reject(error);
        base.#serving.promise.catch(() => {});

        // end the open sends of every party
        for (const party of [base, ...base.#parties.values()]) {
            for (const open of party.#open.values()) {
                end(open);
            }
        }
    }

    /** Send once a node serves, sending every party's open reads and mutations to a new one. */
    #serve(frame: Extract<ChannelFrame, { readonly kind: "serving" }>, isNew: boolean): void {
        // let the waiting sends go, and the later ones after a failure
        const serving = Promise.withResolvers<void>();
        serving.resolve();
        this.#node = frame.node;
        this.#serving.resolve();
        this.#serving = serving;

        // send the open ones again
        if (isNew) {
            for (const party of [this, ...this.#parties.values()]) {
                for (const [id, open] of party.#open) {
                    this.#channel.notify({ kind: "send", from: party.party, id, send: open.send });
                }
            }
        }

        // take the connection once changed, and the sync
        if (!ObjectConnectionState.equals(this.connection.value, frame.sync.connection)) {
            this.connection.set(frame.sync.connection);
        }
        this.sync.set(frame.sync);
    }

    /** Take an answer frame of this party's open sends. */
    #receive(frame: ChannelFrame): void {
        // skip another party's frame, or a frame that answers none
        if (!("to" in frame) || frame.to !== this.party) {
            return;
        }

        // take a page or a value
        if (frame.kind === "page") {
            this.#take(frame.id, (open) => open.page(frame.page));
        } else if (frame.kind === "value") {
            this.#take(frame.id, (open) => open.value(frame.value));
        }
        // take what commits changed together, before anything renders
        else if (frame.kind === "advance") {
            for (const change of frame.changes) {
                this.#take(change.id, (open) => open.advance(change));
            }
        }
        // end the send with its answer or failure
        else {
            const open = this.#open.get(frame.id);
            this.#open.delete(frame.id);
            if (frame.kind === "answer") {
                open?.answer(frame.value);
            } else {
                open?.fail(Failure.error(frame.failure));
            }
        }
    }

    /** Leave an ended node, keeping every party's reads and mutations for the next one. */
    #stop(reason: "stopped" | "replaced"): void {
        // wait for the next node
        this.#node = undefined;
        this.#serving = Promise.withResolvers<void>();
        this.#ready.clear();
        this.connection.setIfChanged(ObjectConnectionState.connecting);
        this.sync.set({ ...this.sync.value, connection: ObjectConnectionState.connecting });

        // keep what the next node takes again, and fail the rest
        for (const party of [this, ...this.#parties.values()]) {
            for (const [id, open] of party.#open) {
                if (REPEATED.has(open.send.verb)) {
                    party.#open.set(id, { ...open, send: open.repeat() });
                } else {
                    party.#open.delete(id);
                    open.fail(
                        ObjectChannel.#unavailable(
                            `the channel's replica is unavailable: ${reason}`,
                        ),
                    );
                }
            }
        }
    }

    /** Send frames with their trace, and take each traced one in a span below its sender's. */
    static propagate(
        channel: Channel<unknown>,
        isOwn: (to: string) => boolean,
        refuse: (error: Error) => void,
        scope: TelemetryScope,
        telemetry: Environment["telemetry"],
    ): Channel<ChannelFrame> {
        // send each frame to its address with the active trace and whether it traces
        const notify = (frame: ChannelFrame) => {
            const trace = new Headers();
            Telemetry.inject(trace, telemetry);
            channel.notify({
                format: CHANNEL_FORMAT.tag,
                to: address(frame),
                trace: Object.fromEntries(trace),
                isTraced: telemetry.isTraced(),
                frame,
            });
        };

        // read a frame, failing a refused send back to its party
        const read = (frame: unknown): ChannelFrame | undefined => {
            // take a frame the schema accepts
            const parsed = ChannelFrame.safeParse(frame);
            if (parsed.success) {
                return parsed.data;
            }

            // refuse a frame that names no send
            const send = ChannelSendAddress.safeParse(frame);
            if (!send.success) {
                throw parsed.error;
            }

            // fail the send with the refusal, so its party stops waiting
            const detail = schema.prettifyError(parsed.error);
            const error = ObjectError.of("FRAME_INVALID", `frame is invalid: ${detail}`);
            const failure = Failure.of(error);
            notify({ kind: "fail", to: send.data.from, id: send.data.id, failure });

            return undefined;
        };

        return {
            notify,
            delivery: (token) => channel.delivery(token),
            close: () => channel.close(),
            listen: (listener) =>
                channel.listen({
                    ...listener,
                    receive: (value) => {
                        // skip another party's frames before parsing them
                        const addressed = ChannelEnvelopeAddress.parse(value);
                        if (!isOwn(addressed.to)) {
                            return;
                        }

                        // skip an older build's frame, as its page yields the device to this one
                        // NOTE #Robustness: a pre-election leader never yields, so its page must be closed
                        const version = CHANNEL_FORMAT.compare(addressed.format);
                        if (version === "older") {
                            return;
                        }
                        // refuse a newer build's frame, as a later page leads the device
                        else if (version === "newer") {
                            refuse(
                                ObjectError.of(
                                    "BUILD_CONFLICT",
                                    `cannot read the channel: a later page runs format '${String(addressed.format)}'`,
                                ),
                            );
                            return;
                        }
                        // refuse a frame of no channel format
                        else if (version === undefined) {
                            const format = JSON.stringify(addressed.format) ?? "none";
                            refuse(
                                ObjectChannel.#unavailable(
                                    `the channel is unavailable: format ${format} is not ${CHANNEL_FORMAT.tag}`,
                                ),
                            );
                            return;
                        }

                        // take an untraced frame without a span, as its sender suppressed tracing
                        const envelope = ChannelEnvelope.parse(value);
                        if (!envelope.isTraced) {
                            telemetry.untraced(() => {
                                const frame = read(envelope.frame);
                                if (frame !== undefined) {
                                    listener.receive(frame);
                                }
                            });
                        }
                        // take a traced frame below its sender's trace, parsing it in the span
                        else {
                            const parent = Telemetry.extract(
                                new Headers(envelope.trace),
                                telemetry,
                            );
                            const received = telemetry.context.with(parent, () =>
                                scope.span("destack.channel.receive", {}, (span) => {
                                    // read the frame's kind and items, then take it
                                    const frame = read(envelope.frame);
                                    if (frame === undefined) {
                                        return;
                                    }
                                    span.setAttribute(FRAME_ATTRIBUTE, frame.kind);
                                    if (frame.kind === "value") {
                                        span.setAttribute(ITEMS_ATTRIBUTE, count(frame.value));
                                    } else if (frame.kind === "advance") {
                                        span.setAttribute(ITEMS_ATTRIBUTE, items(frame.changes));
                                    }
                                    listener.receive(frame);
                                }),
                            );
                            received.catch((error: unknown) => globalThis.reportError(error));
                        }
                    },
                }),
        };
    }

    /** Apply a query's changes to the rows kept by key, each unchanged row the same object. */
    static #applied(): (value: unknown) => readonly FindResult[] {
        const kept = new Map<string, FindResult>();

        return (value) => {
            // keep each new or changed row, parsing only those
            const change = RowChange.parse(value);
            for (const row of change.rows) {
                const found = mapValues<JsonObject, FindResult>(row, (field) => field);
                kept.set(ObjectChannel.key(found), found);
            }

            // list the rows in order, letting go of those the query left
            const ordered = change.order.map((key) => present(kept.get(key), `the row '${key}'`));
            const listed = new Set(change.order);
            for (const key of kept.keys()) {
                if (!listed.has(key)) {
                    kept.delete(key);
                }
            }

            return ordered;
        };
    }

    /** Read a followed row's key: its object's identifier, which every found object carries. */
    static key(row: FindResult): string {
        const id = row["id"];
        if (typeof id !== "string") {
            throw new TypeError("a followed row has no identifier");
        }

        return id;
    }

    /** Build the failure of a send the node could not answer, which the party retries. */
    static #unavailable(message: string): Error {
        return ObjectError.of("SERVER_UNAVAILABLE", message);
    }
}

/** Count a value's items: an array's length, one for another value. */
function count(value: unknown): number {
    return Array.isArray(value) ? value.length : 1;
}

/** Count the items some changes send. */
export function items(changes: readonly Advance[]): number {
    return changes.reduce((sum, { value }) => (value === undefined ? sum : sum + count(value)), 0);
}

/** Address a frame: the node's to their party or to every party, a party's to the node. */
function address(frame: ChannelFrame): string {
    // address the node's answers to their party, and whether it serves to every party
    if ("to" in frame) {
        return frame.to;
    } else if (frame.kind === "serving" || frame.kind === "stopped") {
        return PARTIES;
    }

    // address a party's probes and sends to the node
    return NODE;
}

/** The most content-addressed declaration entries kept in the origin's Cache API. */
const MAX_DECLARATION_ENTRIES = 64;

/** The subset of the Web Cache API used to cache content-addressed build declarations. */
interface DeclarationCache {
    /** Read a cached response by key. */
    readonly match: (request: string) => Promise<Response | undefined>;
    /** Store a response by key, evicting the oldest entries past the limit. */
    readonly put: (request: string, response: Response) => Promise<void>;
}

/** Open the origin's declaration cache when the runtime provides the Web Cache API. */
async function openDeclarationCache(): Promise<DeclarationCache | undefined> {
    if (!("caches" in globalThis)) {
        return undefined;
    }
    const storage: unknown = Reflect.get(globalThis, "caches");
    if (typeof storage !== "object" || storage === null || !("open" in storage)) {
        return undefined;
    }
    const open: unknown = Reflect.get(storage, "open");
    if (typeof open !== "function") {
        return undefined;
    }
    const cache: unknown = await Reflect.apply(open, storage, ["destack:declarations"]);
    if (typeof cache !== "object" || cache === null || !("match" in cache) || !("put" in cache)) {
        return undefined;
    }
    const match: unknown = Reflect.get(cache, "match");
    const put: unknown = Reflect.get(cache, "put");
    const keys: unknown = Reflect.get(cache, "keys");
    const remove: unknown = Reflect.get(cache, "delete");
    if (typeof match !== "function" || typeof put !== "function") {
        return undefined;
    }

    return {
        match: async (request) => {
            const answer: unknown = await Reflect.apply(match, cache, [request]);

            return answer instanceof Response ? answer : undefined;
        },
        put: async (request, response) => {
            await Reflect.apply(put, cache, [request, response]);

            // evict the oldest entries once the cache grows past the limit
            if (typeof keys === "function" && typeof remove === "function") {
                const stored: unknown = await Reflect.apply(keys, cache, []);
                if (Array.isArray(stored) && stored.length > MAX_DECLARATION_ENTRIES) {
                    const excess = stored.slice(0, stored.length - MAX_DECLARATION_ENTRIES);
                    await Promise.all(
                        excess.map(async (entry) => {
                            await Reflect.apply(remove, cache, [entry]);
                        }),
                    );
                }
            }
        },
    };
}
