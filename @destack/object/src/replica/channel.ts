import { Caller } from "@destack/access";
import { type Channel, Condition, LogPosition } from "@destack/db";
import { type Environment, Telemetry, abortable } from "@destack/environment";
import { Failure } from "@destack/error";
import {
    canonicalize,
    Digest,
    Format,
    type JsonObject,
    JsonValue,
    mapValues,
    present,
    schema,
} from "@destack/schema";
import { DeclarationName, graph, type Kind, PackageId, PackageVersion } from "@destack/package";
import * as sync from "@destack/sync";
import { TelemetryScope } from "@destack/telemetry";
import { ObjectError } from "../error/error.ts";
import { traceCalls } from "../procedure/telemetry.ts";
import {
    ElevatedError,
    type MutationContext,
    Submission,
    type Writer,
} from "../client/submission.ts";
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
import { QueryCache } from "../client/cache.ts";
import { QuerySubject, type QuerySnapshot, Subscription } from "../client/query.ts";
import type { ObjectSource } from "../client/collection.ts";
import { ObjectType } from "../object/object.ts";
import type { FindResult } from "../query/item.ts";
import { ObjectConnectionState, type ObjectRemote, ObjectSync, type Push } from "./remote.ts";
import { Observable } from "../client/observable.ts";
import {
    ApplyResult,
    PermissionDecision,
    PermissionTarget,
    type ObjectQueryInput,
    PushResult,
    StoreDescription,
    ObjectTypeRequest,
    ObjectStorePage,
    QueryFields,
} from "./replica.ts";
import { ObjectDescription } from "../object/description.ts";
import { OtlpSignal } from "@destack/telemetry/otlp";
import { CACHE_NAMES } from "./cache.ts";

/** A query of the object type a read refers to. */
const QUERY: schema.Schema<Omit<ObjectQueryInput, "object" | "package">> = schema.object({
    scope: schema.string().min(1).exactOptional(),
    ...QueryFields,
});

/** The fields of a read a party sends the serving node, once or to follow. */
const READ = { scope: schema.string(), type: sync.ObjectTypeReference, query: QUERY };

/** A call of an object type's method as the channel sends it. */
const CALL = {
    type: sync.ObjectTypeReference,
    method: schema.string(),
    input: schema.jsonObject(),
    release: sync.Call.shape.release,
    edition: sync.Call.shape.edition,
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
        isQueued: schema.boolean(),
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
        request: ObjectTypeRequest,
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
        types: schema.array(sync.ObjectTypeReference).exactOptional(),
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
        /** The installation acting for the person, absent for the page's own. */
        actor: sync.Subject.exactOptional(),
        ...CALL,
    }),
    schema.object({
        verb: schema.literal("ask"),
        scope: schema.string(),
        /** The installation acting for the person, absent for the page's own. */
        actor: sync.Subject.exactOptional(),
        ...CALL,
    }),
    schema.object({
        verb: schema.literal("mutation"),
        scope: schema.string(),
        mutation: schema.string(),
        /** What the nodes before this one did with it. */
        stage: MutationStage,
        /** The types of the calls a node before this one predicted. */
        types: schema.array(sync.ObjectTypeReference),
        /** The installation acting for the person, absent for the page's own. */
        actor: sync.Subject.exactOptional(),
    }),
    schema.object({ verb: schema.literal("invoke"), mutation: schema.string(), ...CALL }),
    schema.object({ verb: schema.literal("commit"), mutation: schema.string() }),
    schema.object({ verb: schema.literal("cancel"), mutation: schema.string() }),
    schema.object({
        verb: schema.literal("permissions"),
        scope: schema.string(),
        /** The object, or a new one of its type. */
        target: PermissionTarget,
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
    schema.object({
        verb: schema.literal("ready"),
        scope: schema.string(),
        /** The package of the party's view. */
        package: PackageId,
        /** The package's types of a later release than the node's, with the types they refer to. */
        types: schema.array(ObjectDescription),
    }),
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
            | "permissions"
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
        /** The packages of the node's types. */
        packages: schema.array(PackageVersion),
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
        page: ObjectStorePage,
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
    "permissions",
    "latest",
    "history",
    "ready",
    "chain",
]);

/** The verbs a node answers until the party abandons them. */
export const FOLLOWS: ReadonlySet<Send["verb"]> = new Set([
    "stream",
    "rows",
    "results",
    "hits",
    "permissions",
    "history",
]);

/** The decoder of the parties' OTLP/JSON exports, which travel as text. */
const DECODER = new TextDecoder();

/** The address of the node's frames every party takes: whether it serves. */
const PARTIES = "parties";

/** The format of a channel's frames, which a tab and a device worker of another build refuse. */
export const CHANNEL_FORMAT = new Format("@destack/object", "channel", { current: 34, oldest: 34 });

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
    /** The verb it sends. */
    readonly verb: Send["verb"];
    /** Write the verb for the serving node. */
    readonly write: () => Send;
    /** Write the verb for the next node, as the node before it ends, absent for the same verb. */
    readonly repeat: (() => Send) | undefined;
    /** Take a page of a stream. */
    readonly page: (page: ObjectStorePage) => void;
    /** Take a value before the answer: a read's items, or a mutation's opening. */
    readonly value: (value: unknown) => void;
    /** Take a follow's or a prediction's position, with its value once changed. */
    readonly advance: (advance: Advance) => void;
    /** Take the answer, a stream's end. */
    readonly answer: (value: JsonValue) => void;
    /** Take the failure, or the reason its signal aborted. */
    readonly fail: (reason: unknown) => void;
    /** Take the failure of the party. */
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
    /** The predictions of each scope's mutations, which its undo stack waits for. */
    readonly #queued = new Map<string, Promise<unknown>>();
    /** The live queries of every scope, shared by the replicas that read them. */
    readonly #queries: QueryCache;
    /** Open queries of a type in this tab, by scope and type, for seeding single-row reads. */
    readonly #rows = new Map<
        string,
        Set<{
            readonly query: SendOf<"rows">["query"];
            readonly live: Subscription<readonly FindResult[]>;
        }>
    >();
    /** The node serving the channel, absent while none does. */
    #node: string | undefined;
    /** Settles once a node serves the channel, renewed each time it stops. */
    #serving = Promise.withResolvers<void>();
    /** Ends the channel once a later build serves it. */
    readonly #refusal = new AbortController();
    /** Aborts with the error once a later build serves the channel. */
    readonly end = this.#refusal.signal;
    /** The types each scope's node declared with what it answered, by scope and type. */
    readonly #declared = new Map<
        string,
        {
            readonly scope: string;
            readonly type: sync.ObjectTypeReference;
            readonly answer: Promise<ObjectDescription[]>;
        }
    >();
    /** The scopes' parent chains, by scope and target. */
    readonly #chains = new Map<string, Promise<readonly string[]>>();
    /** The scopes whose replica is ready, by scope and packages, cleared when the node stops. */
    readonly #ready = new Map<string, Promise<void>>();
    /** The packages of the serving node's types. */
    #packages: readonly PackageVersion[] = [];
    /** The content-addressed build declarations, by build and kind. */
    readonly #declarations = new Map<string, Promise<graph.Declaration[]>>();
    /** The origin's declaration cache handle, opened once per channel when available. */
    #declarationCache: Promise<DeclarationCache | undefined> | undefined;
    /** Trace this party's calls: a span and a duration each. */
    readonly #trace: ReturnType<typeof traceCalls>;
    /** The environment the party runs in, whose randomness names its mutations. */
    readonly #environment: Environment;
    /** Never aborts: a channel's node does not move. */
    readonly moves = new AbortController().signal;
    /** The serving node's connection, connecting until a node serves. */
    readonly connection = new Observable<ObjectConnectionState>(ObjectConnectionState.connecting);
    /** The serving node's sync, connecting until a node serves. */
    readonly sync = new Observable<ObjectSync>(ObjectSync.connecting);

    /** Join a channel as one party in an environment. */
    constructor(channel: Channel<unknown>, party: string, environment: Environment) {
        // take the party and its calls' spans
        this.party = party;
        this.#trace = traceCalls("client", CHANNEL_SYSTEM, environment);
        this.#environment = environment;
        this.#queries = new QueryCache(environment.clock, {});

        // listen for the party's frames, then ask whether a node serves
        this.#channel = ObjectChannel.propagate(
            channel,
            (to) => to === party || to === PARTIES,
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

    /** Read the lock a party has on its origin until it ends. */
    static lock(party: string): string {
        return `destack:party:${party}`;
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
    async *stream(
        subscription: sync.Subscription,
        signal: AbortSignal,
    ): AsyncGenerator<ObjectStorePage> {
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
        const { mutations, writerId, chain, origin, isQueued } = push;
        const answer = await this.#send(
            {
                verb: "push",
                home,
                mutations: [...mutations],
                ...(writerId === undefined ? {} : { writerId }),
                chain: [...chain],
                isQueued,
                ...(origin === undefined ? {} : { origin }),
            },
            signal === undefined ? {} : { signal },
        );

        return PushResult.parse(answer);
    }

    /** Declare object types at a scope's node once, which describes those the party lacks. */
    async declare(
        scope: string,
        types: readonly sync.ObjectTypeReference[],
        known: readonly string[],
    ): Promise<ObjectDescription[]> {
        // ask for the types not asked for yet, and again after a failure
        const keyed = new Map(
            types.map((type) => [`${scope}\0${sync.ObjectTypeReference.key(type)}`, type]),
        );
        const lacking = [...keyed].filter(([key]) => !this.#declared.has(key));
        if (lacking.length > 0) {
            const asked = this.#send({
                verb: "declare",
                scope,
                types: lacking.map(([, type]) => type),
                known: [...known],
            })
                .then((answer) => schema.array(ObjectDescription).parse(answer))
                .catch((error: unknown) => {
                    for (const [key] of lacking) {
                        this.#declared.delete(key);
                    }
                    throw error;
                });
            for (const [key, type] of lacking) {
                this.#declared.set(key, { scope, type, answer: asked });
            }
        }

        // join the answers about the types
        const pending = new Set(
            [...keyed.keys()].flatMap((key) => this.#declared.get(key)?.answer ?? []),
        );
        const answers = await Promise.all(pending);

        return answers.flat();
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
        const key = `${build}\0${kind.kindPackageId}\0${kind.kind}`;
        const cached = this.#declarations.get(key);
        if (cached !== undefined) {
            return cached;
        }
        const pending = (async () => {
            // check the origin's Cache API directly to avoid a worker round-trip on warm loads
            const cacheKey = `https://destack.internal/declarations/${build}/${kind.kindPackageId}/${kind.kind}`;
            const cache = await (this.#declarationCache ??= openDeclarationCache());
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
            if (this.#declarations.get(key) === pending) {
                this.#declarations.delete(key);
            }
            throw error;
        });
        this.#declarations.set(key, pending);

        return pending;
    }

    /** Describe object types the store the node reaches serves, every one when given none. */
    async types(
        scope: string,
        request: ObjectTypeRequest = {},
        signal?: AbortSignal,
    ): Promise<ObjectDescription[]> {
        const answer = await this.#send(
            { verb: "types", scope, request },
            signal === undefined ? {} : { signal },
        );

        return schema.array(ObjectDescription).parse(answer);
    }

    /** Read queries of one scope once or live at the node, which selects and nests the objects. */
    reads(scope: string, signal: AbortSignal): Omit<ObjectSource, "call" | "ask" | "upload"> {
        const groups = schema.array(sync.AggregateGroup);

        return {
            clock: this.#environment.clock,
            connection: ObjectSync.connection(this.sync, scope, signal),
            find: (object, query) =>
                this.#found({ verb: "find", scope, ...ObjectChannel.#read(object, query) }),
            get: (object, query, references) =>
                this.#found({
                    verb: "get",
                    scope,
                    ...ObjectChannel.#read(object, query),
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
                        ...ObjectChannel.#read(object, query),
                    }),
                ),
            rows: (object, query) =>
                this.#shared(
                    { verb: "rows", scope, ...ObjectChannel.#read(object, query) },
                    (send) => this.#openRows(send),
                    signal,
                ),
            results: (object, query) =>
                this.#shared(
                    { verb: "results", scope, ...ObjectChannel.#read(object, query) },
                    (send) => this.#live(send, (value) => groups.parse(value)),
                    signal,
                ),
            permissions: (_object, target) =>
                this.#shared(
                    { verb: "permissions", scope, target: PermissionTarget.parse(target) },
                    (send) => this.#live(send, (value) => PermissionDecision.parse(value)),
                    signal,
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
        actor: sync.Subject | undefined,
        mutation = sync.RequestId.create(this.#environment),
    ): Submission<unknown> {
        // order the scope's undo stack after a mutation the node queues
        const predicted = Promise.withResolvers<unknown>();
        if (object.storage !== "ephemeral" && object.storage !== "local") {
            this.#queue(scope, predicted.promise);
        }

        // take the node's prediction, then the home's answer
        const send = {
            verb: "mutate",
            scope,
            mutation,
            stage: "new",
            ...(actor === undefined ? {} : { actor }),
            type: object.typeReference,
            method,
            input: object.generateIds(method, input, this.#environment),
            ...object.version(method),
        } as const;
        let advanced: Advance | undefined;
        const answered = this.#send(send, {
            advance: (advance) => {
                // resolve the prediction, which comes after the follows it changed
                advanced ??= advance;
                predicted.resolve(advance.value);
            },
            repeat: () => ({ ...send, stage: advanced === undefined ? "sent" : "predicted" }),
        }).then(
            (answer) => {
                // take the prediction for an answer only an ended node had, and the answer for a prediction
                const value = answer ?? advanced?.value ?? null;
                if (advanced === undefined) {
                    predicted.resolve(value);
                }

                return value;
            },
            (error: unknown) => {
                throw ElevatedError.attach(error, () => ({
                    scope,
                    calls: [ObjectChannel.#callOf(send)],
                }));
            },
        );

        // fail the prediction with a failure before it
        answered.catch((error: unknown) => predicted.reject(error));

        return new Submission(predicted.promise, answered);
    }

    /** Call an object type's method that reads at its home, through the node. */
    ask(
        scope: string,
        object: ObjectType,
        method: string,
        input: JsonObject,
        actor: sync.Subject | undefined,
    ): Promise<unknown> {
        return this.#send({
            verb: "ask",
            scope,
            ...(actor === undefined ? {} : { actor }),
            type: object.typeReference,
            method,
            input,
            ...object.version(method),
        });
    }

    /** Predict several calls at the node as one mutation, the run itself staying here. */
    mutation<Value>(
        scope: string,
        run: (mutation: MutationContext) => Promise<Value>,
        actor: sync.Subject | undefined,
        id = sync.RequestId.create(this.#environment),
    ): Submission<Value> {
        // act as the installation at every node
        const sender = actor === undefined ? {} : { actor };

        // order the scope's undo stack after the mutation
        const predictedThere = Promise.withResolvers<void>();
        this.#queue(scope, predictedThere.promise);
        const calls: SendOf<"invoke">[] = [];
        let opened = Promise.withResolvers<void>();
        let stage: MutationStage = "sent";
        let end: SendOf<"commit" | "cancel"> | undefined;
        const settled = this.#send(
            { verb: "mutation", scope, mutation: id, stage: "new", types: [], ...sender },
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
                        ...sender,
                        types: calls.map((call) => call.type),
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
        const invoke = async (
            object: ObjectType,
            method: string,
            input: JsonObject,
            version = object.version(method),
        ) => {
            // keep the call for the next node once predicted
            const call: SendOf<"invoke"> = {
                verb: "invoke",
                mutation: id,
                type: object.typeReference,
                method,
                input: object.generateIds(method, input, this.#environment),
                ...version,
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
        const answered = Promise.all([predicted, settled]).then(
            ([result]) => result,
            (error: unknown) => {
                throw ElevatedError.attach(error, () => ({
                    scope,
                    calls: calls.map((call) => ObjectChannel.#callOf(call)),
                }));
            },
        );

        return new Submission(predicted, answered);
    }

    /** Read a scope's chain at a scope's node. */
    chain(scope: string, of: string): Promise<readonly string[]> {
        // reuse a scope's complete parent chain
        const key = `${scope}\0${of}`;
        const cached = this.#chains.get(key);
        if (cached !== undefined) {
            return cached;
        }
        const pending = this.#send({ verb: "chain", scope, of })
            .then((answer) => {
                const chain = schema.array(schema.string()).parse(answer);
                if (chain.at(-1) !== sync.Scope.universe.id && this.#chains.get(key) === pending) {
                    this.#chains.delete(key);
                }

                return chain;
            })
            .catch((error: unknown) => {
                if (this.#chains.get(key) === pending) {
                    this.#chains.delete(key);
                }
                throw error;
            });
        this.#chains.set(key, pending);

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

    /** Settle once the scope's node has the caller's access rows and the party's later types. */
    ready(scope: string, objects: readonly ObjectType[], packageId: PackageId): Promise<void> {
        // reuse a scope's readiness until the node stops
        const packages = ObjectType.packages(objects);
        const key = canonicalize({ scope, package: packageId, packages });
        const cached = this.#ready.get(key);
        if (cached !== undefined) {
            return cached;
        }
        const pending = this.#send(() => ({
            verb: "ready",
            scope,
            package: packageId,
            types: this.#later(objects.filter((type) => type.package.id === packageId)),
        }))
            .then(() => undefined)
            .catch((error: unknown) => {
                if (this.#ready.get(key) === pending) {
                    this.#ready.delete(key);
                }
                throw error;
            });
        this.#ready.set(key, pending);

        return pending;
    }

    /** Describe the types later than the node's, with the types they refer to. */
    #later(objects: readonly ObjectType[]): ObjectDescription[] {
        const types = objects.filter((type) => type.compare(this.#packages) === "later");

        return [...types, ...ObjectType.dependencies(types)].map((type) =>
            ObjectDescription.of(type),
        );
    }

    /** The person's undo and redo at the node, for one scope. */
    undoStack(scope: string): Omit<ObjectReplica["$undoStack"], "listen"> {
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
        };
    }

    /** Read and toggle a scope's undo stack only once a prediction joined it, failed or not. */
    #queue(scope: string, predicted: Promise<unknown>): void {
        const settled = predicted.catch(() => undefined);
        this.#queued.set(scope, Promise.all([this.#settled(scope), settled]));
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
            readonly page?: (page: ObjectStorePage) => void;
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

    /** Read a call a party sent as its home reads it. */
    static #callOf(send: SendOf<"mutate" | "invoke">): sync.Call {
        const { type, method, input, release, edition } = send;

        return { type, method, input, release, edition };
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
            ...(types === undefined ? {} : { types: types.map((type) => type.typeReference) }),
            ...rest,
        };

        return this.#live(send, (value) => SearchResult.parse(value));
    }

    /** Write what a read of an object type sends. */
    static #read(
        object: ObjectType,
        query: Omit<ObjectQueryInput, "object" | "package">,
    ): Pick<SendOf<"rows">, "type" | "query"> {
        return { type: object.typeReference, query: QUERY.parse(query) };
    }

    /** Open a row follow, seeding a plain id read from an open query of the same type. */
    #openRows(send: SendOf<"rows">): Subscription<readonly FindResult[]> {
        // seed from an open query of the same type when this read asks for one plain row by id
        const key = `${send.scope}\0${sync.ObjectTypeReference.key(send.type)}`;
        const opened = this.#live(send, ObjectChannel.#applied(), this.#seedRow(key, send.query));
        if (send.query.columns !== undefined) {
            return opened;
        }
        const entry = { query: send.query, live: opened };
        const open = this.#rows.get(key) ?? new Set();
        open.add(entry);
        this.#rows.set(key, open);

        return {
            ...opened,
            close: async () => {
                open.delete(entry);
                if (open.size === 0) {
                    this.#rows.delete(key);
                }
                await opened.close();
            },
        };
    }

    /** Seed a plain single-row id read from an open query of the same type in this tab. */
    #seedRow(
        key: string,
        query: SendOf<"rows">["query"],
    ): QuerySnapshot<readonly FindResult[]> | undefined {
        // require a plain single-row read by id, optionally narrowed by scope
        const { where, columns, extras, deleted, archived } = query;
        const open = this.#rows.get(key);
        const condition =
            where !== undefined && typeof where === "object" && !Array.isArray(where)
                ? where
                : undefined;
        const { id, scope, ...other } = condition ?? {};
        if (
            open === undefined ||
            columns !== undefined ||
            extras !== undefined ||
            Object.keys(query.with ?? {}).length > 0 ||
            typeof id !== "string" ||
            (scope !== undefined && typeof scope !== "string") ||
            Object.keys(other).length > 0
        ) {
            return undefined;
        }

        // find the row in an open query whose phase matches and strip its extra fields
        for (const entry of open) {
            const latest = entry.live.latest();
            const found = latest?.value.find(
                (row) => row["id"] === id && (scope === undefined || row["scope"] === scope),
            );
            if (found === undefined || latest === undefined) {
                continue;
            }
            const isDeleted = found["deletedAt"] !== null && found["deletedAt"] !== undefined;
            const isArchived = found["archivedAt"] !== null && found["archivedAt"] !== undefined;
            if (
                (deleted === "only" ? !isDeleted : deleted !== "include" && isDeleted) ||
                (archived === "only" ? !isArchived : archived !== "include" && isArchived)
            ) {
                continue;
            }
            const strip = new Set([
                ...Object.keys(entry.query.with ?? {}),
                ...Object.keys(entry.query.extras ?? {}),
            ]);
            const row =
                strip.size === 0
                    ? found
                    : Object.fromEntries(
                          Object.entries(found).filter(([name]) => !strip.has(name)),
                      );

            return { value: [row], position: latest.position, isComplete: false };
        }

        return undefined;
    }

    /** Follow a send for one reader until its signal aborts, sharing the same send's follow. */
    #shared<Request extends Send, Value>(
        send: Request,
        open: (send: Request) => Subscription<Value>,
        signal: AbortSignal,
    ): Subscription<Value> {
        // share the follow, and let go once
        const live = this.#queries.subscribe(canonicalize(send), () => open(send));
        const close = async () => {
            signal.removeEventListener("abort", abort);
            await live.close();
        };
        const abort = () => void close().catch(reportError);
        signal.addEventListener("abort", abort, { once: true });

        // end a read of a closed tab at once
        if (signal.aborted) {
            abort();
        }

        return { ...live, close };
    }

    /** Follow a send at the node, giving each value to its observers before its position. */
    #live<Value>(
        send: Send,
        parse: (value: unknown) => Value,
        initial?: QuerySnapshot<Value>,
    ): Subscription<Value> {
        // take each position the node sends with its changed value, a complete one making the query ready
        const closing = new AbortController();
        const first = Promise.withResolvers<void>();
        const complete = Promise.withResolvers<void>();
        const subject = new QuerySubject<Value>();
        let isSeeded = initial !== undefined;
        if (initial !== undefined) {
            subject.next(initial);
            first.resolve();
        }
        const sent = this.#send(send, {
            signal: closing.signal,
            advance: (advance) => {
                // give the value to the observers, skipping a duplicate incomplete echo of a seed
                const value =
                    "value" in advance
                        ? parse(advance.value)
                        : present(subject.latest, "the query's value").value;
                const isDuplicateSeed =
                    isSeeded &&
                    !advance.isComplete &&
                    subject.latest !== undefined &&
                    canonicalize(value) === canonicalize(subject.latest.value);
                isSeeded = false;
                if (isDuplicateSeed) {
                    return;
                }
                subject.next({
                    value,
                    position: advance.position,
                    isComplete: advance.isComplete,
                });
                first.resolve();
                if (advance.isComplete) {
                    complete.resolve();
                }
            },
            refuse: (error, fail) => {
                // end without a value
                if (subject.latest === undefined) {
                    fail(error);
                }
                // fail only the readiness beside a value
                else {
                    first.reject(error);
                    complete.reject(error);
                }
            },
        });

        // fail readiness and the observers when the node refuses the query, unless closed
        sent.then(
            () => subject.complete(),
            (error: unknown) => {
                if (!closing.signal.aborted) {
                    first.reject(error);
                    complete.reject(error);
                    subject.error(error);
                }
            },
        );
        first.promise.catch(() => {});
        complete.promise.catch(() => {});

        return {
            ready: complete.promise,
            read: async () => {
                // take the first value, complete or not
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
        for (const id of this.#open.keys()) {
            this.#abandon(id, left);
        }

        // end its queries, then leave
        await this.#queries.close();
        await this.#channel.close();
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
        verb: Send | (() => Send),
        options: {
            /** Abandons the send. */
            readonly signal?: AbortSignal;
            /** Take a page of a stream. */
            readonly page?: (page: ObjectStorePage) => void;
            /** Take a value before the answer. */
            readonly value?: (value: unknown) => void;
            /** Take a follow's or a prediction's position. */
            readonly advance?: (advance: Advance) => void;
            /** Take the failure of the party, failing the send by default. */
            readonly refuse?: (error: unknown, fail: (error: unknown) => void) => void;
            /** Write the verb for the next node, the same by default. */
            readonly repeat?: () => Send;
        } = {},
    ): Promise<JsonValue> {
        // wait for the node unless abandoned first, then number the send
        const { signal, page = () => {}, value = () => {}, advance = () => {} } = options;
        await (signal === undefined
            ? this.#serving.promise
            : abortable(this.#serving.promise, signal));
        const id = this.#next;
        this.#next += 1;
        const write = typeof verb === "function" ? verb : () => verb;
        const send = write();
        const answered = Promise.withResolvers<JsonValue>();
        this.#open.set(id, {
            verb: send.verb,
            write,
            repeat: options.repeat,
            page,
            value,
            advance,
            answer: answered.resolve,
            fail: answered.reject,
            refuse: (error) => (options.refuse ?? answered.reject)(error, answered.reject),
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
                { signal, isLasting: FOLLOWS.has(send.verb) },
            );
        } finally {
            this.#open.delete(id);
            signal?.removeEventListener("abort", abandon);
        }
    }

    /** Take the node's presence, or an answer to one of the party's sends. */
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
        // take an answer
        else {
            this.#receive(frame);
        }
    }

    /** Fail the open sends and the later ones until a node serves, except follows with a value. */
    fail(error: unknown): void {
        // leave the node
        this.#leave(error);

        // go offline until the next node
        const connection = ObjectConnectionState.offline(error);
        this.connection.set(connection);
        this.sync.set({ ...this.sync.value, connection });
    }

    /** Fail the sends at a later build's node for good, except the values of follows. */
    refuse(error: unknown): void {
        this.#refusal.abort(error);
        this.#leave(error);
    }

    /** Fail the open sends except follows with a value, and the later ones until a node serves. */
    #leave(error: unknown): void {
        // leave the node, and fail the waiting and later sends
        this.#node = undefined;
        this.#ready.clear();
        this.#serving.reject(error);
        this.#serving = Promise.withResolvers<void>();
        this.#serving.reject(error);
        this.#serving.promise.catch(() => {});

        // fail the open sends
        for (const open of this.#open.values()) {
            open.refuse(error);
        }
    }

    /** Send once a node serves, sending the open reads and mutations to a new one. */
    #serve(frame: Extract<ChannelFrame, { readonly kind: "serving" }>, isNew: boolean): void {
        // let the waiting sends go, and the later ones after a failure
        const serving = Promise.withResolvers<void>();
        serving.resolve();
        this.#node = frame.node;
        this.#packages = frame.packages;
        this.#serving.resolve();
        this.#serving = serving;

        // declare the types at a new node, then send the open ones again
        if (isNew) {
            const scopes = Map.groupBy(this.#declared.values(), ({ scope }) => scope);
            for (const [scope, declared] of scopes) {
                const id = this.#next;
                this.#next += 1;
                const types = declared.map(({ type }) => type);
                const known = types.map((type) => sync.ObjectTypeReference.key(type));
                const send: Send = { verb: "declare", scope, types, known };
                this.#channel.notify({ kind: "send", from: this.party, id, send });
            }
            for (const [id, open] of this.#open) {
                this.#channel.notify({ kind: "send", from: this.party, id, send: open.write() });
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

    /** Leave an ended node, keeping the open reads and mutations for the next one. */
    #stop(reason: "stopped" | "replaced"): void {
        // wait for the next node
        this.#node = undefined;
        this.#serving = Promise.withResolvers<void>();
        this.#ready.clear();
        this.connection.setIfChanged(ObjectConnectionState.connecting);
        this.sync.set({ ...this.sync.value, connection: ObjectConnectionState.connecting });

        // repeat some sends, and fail the rest
        for (const [id, open] of this.#open) {
            const isRepeated = REPEATED.has(open.verb);
            const repeated = isRepeated ? open.repeat?.() : undefined;
            if (repeated !== undefined) {
                this.#open.set(id, { ...open, write: () => repeated });
            } else if (!isRepeated) {
                this.#open.delete(id);
                open.fail(
                    ObjectChannel.#unavailable(`the channel's replica is unavailable: ${reason}`),
                );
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

/**
 * The most declaration entries the browser stores: four releases of a space with five apps.
 *
 * One release has 57: the package of 41 builds, and the settings and setting groups of 8.
 */
const MAX_DECLARATION_ENTRIES = 4 * 57;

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
    const cache: unknown = await Reflect.apply(open, storage, [CACHE_NAMES.declaration]);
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
