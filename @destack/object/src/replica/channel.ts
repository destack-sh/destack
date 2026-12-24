import { Caller } from "@destack/access";
import { type Channel, Condition, LogPosition } from "@destack/db";
import { type Environment, Telemetry, abortable, TaskGroup } from "@destack/environment";
import { Failure } from "@destack/error";
import {
    Digest,
    Format,
    type JsonObject,
    JsonValue,
    mapValues,
    present,
    schema,
    Uuid,
} from "@destack/schema";
import { DeclarationName, graph, type Kind, PackageId } from "@destack/package";
import * as sync from "@destack/sync";
import { type Attributes, TelemetryScope } from "@destack/telemetry";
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
import type { DeviceReplica } from "../device/replica.ts";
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

/** A search's result as the channel sends it, beside the hits' types. */
const SEARCH_RESULT = SearchResult.extend({
    types: schema.array(schema.lazy(() => ObjectDescription)),
});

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
        /** The types the party knows, by reference key, which the answer leaves out. */
        known: schema.array(schema.string()),
        types: schema.array(sync.ObjectTypeReference),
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
        /** The types the party knows, by reference key, which its hits come without. */
        known: schema.array(schema.string()),
        text: schema.string(),
        types: schema.array(TYPE).exactOptional(),
        limit: schema.number(),
        where: Condition.schema.exactOptional(),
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
type Send = schema.Infer<typeof Send>;

/** A verb a party sends, narrowed to some by name. */
type SendOf<Verb extends Send["verb"]> = Extract<Send, { readonly verb: Verb }>;

/** A frame that reads or changes objects, whose types its node declares first. */
type ObjectSend = Extract<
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
        /** What a commit changed for the party's follows and predictions, in order. */
        changes: schema.array(
            schema.object({
                id: schema.number().int(),
                position: LogPosition,
                /** The new value, absent for the one it had. */
                value: schema.unknown().exactOptional(),
                /** Whether the value is whole, not rows or hits before every home answered. */
                isComplete: schema.boolean(),
            }),
        ),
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

/** A follow's or a prediction's position, with its value once changed. */
type Advance = Extract<ChannelFrame, { readonly kind: "advance" }>["changes"][number];

/** A query's rows as a node sends them once, each a found object. */
const FOUND = schema.array(schema.record(schema.string(), schema.unknown()));

/** A followed query's change: its rows' keys in order, and the rows new or changed since. */
const RowChange = schema.object({
    order: schema.array(schema.string()),
    rows: schema.array(schema.jsonObject()),
});
/** A followed query's change. */
type RowChange = schema.Infer<typeof RowChange>;

/** The address of the frames the node serving a channel takes. */
const NODE = "node";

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

/** The encoder of the parties' OTLP/JSON exports, which travel as text. */
const ENCODER = new TextEncoder();

/** The decoder of the parties' OTLP/JSON exports, which travel as text. */
const DECODER = new TextDecoder();

/** The address of the node's frames every party takes: whether it serves. */
const PARTIES = "parties";

/** The format of a channel's frames, which a tab and a device worker of another build refuse. */
export const CHANNEL_FORMAT = new Format("@destack/object", "channel", { current: 18, oldest: 18 });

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
}

/**
 * The wait after which a prediction counts as stalled, in milliseconds.
 *
 * A prediction crosses one in-browser channel hop and one local write, about a millisecond.
 * A thousand times that is a follow that stopped publishing, not a slow one.
 */
const PREDICTION_STALL = 1000;

/**
 * The longest a commit's changes wait for the party's other follows, in milliseconds.
 *
 * It is two frames of a 60 Hz display, as a page's title follows its text within one to two.
 */
const COMMIT_WAIT = 33;

/** The RPC system of a channel's calls, as OpenTelemetry's `rpc.system.name` reports it. */
const CHANNEL_SYSTEM = "destack.channel";

/** The span attribute with a received frame's kind. */
const FRAME_ATTRIBUTE = "destack.channel.frame";

/** The span attribute with the items a value frame sends, one for a value of another shape. */
const ITEMS_ATTRIBUTE = "destack.channel.items";

/** An ephemeral object, by its identifier. */
const EphemeralObject = schema.looseObject({ id: schema.string() });

/** Wait until a party ends, such as a tab that closes or crashes, or until the signal aborts. */
export type PartyEnd = (party: string, signal: AbortSignal) => Promise<void>;

/** One follow of a party. */
interface PartyFollow {
    /** The replica it reads, which makes its follows decide again. */
    readonly replica: Pick<DeviceReplica, "$beat">;
    /** Whether the party's other follows wait for it, as for all but a search. */
    readonly isAwaited: boolean;
    /** What it reads, to log it by. */
    readonly attributes: Attributes;
}

/** The node a channel's parties reach, with what it has open for them. */
interface ChannelHost {
    /** The node's remote, for the replica verbs. */
    readonly remote: ObjectRemote;
    /** The replica of each scope. */
    readonly replicas: (scope: string) => Promise<DeviceReplica>;
    /** The serving node, which stores the parties' telemetry. */
    readonly node: Pick<DeviceReplica, "$export">;
    /** The follows of each party that has any. */
    readonly parties: Map<string, PartyFollows>;
    /** The parties' open mutations, by identifier. */
    readonly mutations: Map<string, ChannelMutation>;
    /** The predictions running now, which the node tells their parties before it stops. */
    readonly predictions: Set<Promise<void>>;
    /** How to delete each party's ephemeral objects once it ends, by their type and identifier. */
    readonly ephemerals: Map<string, Map<string, () => PromiseLike<unknown>>>;
    /** Wait until a party ends. */
    readonly ended: PartyEnd;
    /** The node's open work, which stops with it. */
    readonly tasks: TaskGroup;
    /** The spans of the node's answers. */
    readonly scope: TelemetryScope;
}

/** What records the follows of a party until it ends. */
type PartyHost = Pick<ChannelHost, "parties" | "ended" | "tasks" | "scope">;

/** A party's follow with what it last sent. */
interface FollowState extends PartyFollow {
    /** The position it reached, none before its first value. */
    position: LogPosition | undefined;
    /** Whether the others wait for it, as they do after its first whole value. */
    isWhole: boolean;
}

/** The follows of one party at the serving node, which send what a commit changed together. */
export class PartyFollows {
    /** The channel to the party. */
    readonly #channel: Pick<Channel<ChannelFrame>, "notify">;
    /** The party. */
    readonly #party: string;
    /** The clock and telemetry of the node. */
    readonly #environment: Environment;
    /** The spans of the node's answers. */
    readonly #scope: TelemetryScope;
    /** Each follow by its send, with the position it reached and whether its value is whole. */
    readonly #follows = new Map<number, FollowState>();
    /** The latest position a follow of the party reached or was asked for. */
    #position: LogPosition | undefined;
    /** The changes to send once the other follows of their replicas reach their positions. */
    #changes: Advance[] = [];
    /** The latest position each replica was beaten for. */
    readonly #beats = new WeakMap<PartyFollow["replica"], LogPosition>();
    /** Stops the wait for the other follows, none while no change waits. */
    #waiting: AbortController | undefined;

    /** Start without follows. */
    constructor(
        channel: Pick<Channel<ChannelFrame>, "notify">,
        party: string,
        environment: Environment,
        scope: TelemetryScope,
    ) {
        // send to the party
        this.#channel = channel;
        this.#party = party;
        this.#environment = environment;
        this.#scope = scope;
    }

    /** The latest position of the party, which its later changes never go below. */
    get position(): LogPosition | undefined {
        return this.#position;
    }

    /** Add a follow by its send. */
    add(id: number, follow: PartyFollow): void {
        this.#follows.set(id, { ...follow, position: undefined, isWhole: false });
    }

    /** Make every follow decide again at a position, those of one replica together. */
    async beat(position: LogPosition, signal: AbortSignal): Promise<void> {
        this.#advance(position);
        const replicas = new Set([...this.#follows.values()].map(({ replica }) => replica));
        await Promise.all([...replicas].map((replica) => replica.$beat(position, signal)));
    }

    /** Send a follow's change with those of its replica's other follows at its position. */
    send(change: Advance): void {
        // read whether the others wait for the follow, as they do after its first whole value
        const follow = present(this.#follows.get(change.id), `the follow '${change.id}'`);
        const isAwaited = follow.isWhole;
        follow.position = change.position;
        follow.isWhole = follow.isAwaited && change.isComplete;
        this.#advance(change.position);

        // let a change the others wait for wait for them too
        if (isAwaited) {
            this.#changes.push(change);
        }
        // send another at once, after the earlier ones of its follow
        else {
            const earlier = this.#changes.filter(({ id }) => id === change.id);
            this.#changes = this.#changes.filter(({ id }) => id !== change.id);
            this.#notify([...earlier, change]);
        }
        this.#settle();

        // beat the follows the commit left as they were once, as they publish no position otherwise
        const { replica } = follow;
        const { signal } = this.#waiting ?? {};
        const beaten = this.#beats.get(replica);
        const isLater = beaten === undefined || LogPosition.isAfter(change.position, beaten);
        const isLate = isLater && this.#late().some((late) => late.replica === replica);
        if (signal !== undefined && isLate) {
            this.#beats.set(replica, change.position);
            replica.$beat(change.position, signal).catch((error: unknown) => {
                if (!signal.aborted) {
                    globalThis.reportError(error);
                }
            });
        }
    }

    /** Let the others go on without a follow until its next whole value. */
    skip(id: number): void {
        const follow = present(this.#follows.get(id), `the follow '${id}'`);
        follow.isWhole = false;
        this.#settle();
    }

    /** Delete a follow, with its changes. */
    delete(id: number): void {
        this.#follows.delete(id);
        this.#changes = this.#changes.filter((change) => change.id !== id);
        this.#settle();
    }

    /** Take a later position as the latest. */
    #advance(position: LogPosition): void {
        if (this.#position === undefined || LogPosition.isAfter(position, this.#position)) {
            this.#position = position;
        }
    }

    /** Send the changes of each replica whose follows are at one position, others after a wait. */
    #settle(): void {
        // send the changes nothing waits for
        const late = new Set(this.#late().map(({ replica }) => replica));
        this.#flush(({ id }) => {
            const { replica } = present(this.#follows.get(id), `the follow '${id}'`);

            return !late.has(replica);
        });

        // stop waiting without a change
        if (this.#changes.length === 0) {
            this.#waiting?.abort();
            this.#waiting = undefined;
        }
        // send the others after a wait
        else if (this.#waiting === undefined) {
            const { clock } = this.#environment;
            const waiting = new AbortController();
            const timer = clock.setTimeout(() => {
                this.#waiting = undefined;
                this.#logLate();
                this.#flush(() => true);
            }, COMMIT_WAIT);
            waiting.signal.addEventListener("abort", () => clock.clearTimeout(timer));
            this.#waiting = waiting;
        }
    }

    /** List the follows behind another of their replica, as a commit writes to one replica. */
    #late(): FollowState[] {
        // read the latest position of each replica
        const latest = new Map<FollowState["replica"], LogPosition>();
        for (const { replica, position } of this.#follows.values()) {
            const known = latest.get(replica);
            const isLater =
                position !== undefined &&
                (known === undefined || LogPosition.isAfter(position, known));
            if (isLater) {
                latest.set(replica, position);
            }
        }

        // leave out a follow with a partial value, which the others go on without
        return [...this.#follows.values()].filter(({ replica, position, isWhole }) => {
            const known = latest.get(replica);

            return (
                isWhole &&
                position !== undefined &&
                known !== undefined &&
                LogPosition.isAfter(known, position)
            );
        });
    }

    /** Log each follow the waiting changes go on without. */
    #logLate(): void {
        const waiting = new Set(this.#changes.map(({ id }) => this.#follows.get(id)?.replica));
        const late = this.#late().filter(({ replica }) => waiting.has(replica));
        for (const { attributes, position } of late) {
            this.#scope.log.debug("destack.channel.commit.late", {
                ...attributes,
                "destack.position.sequence": present(position, "its position").sequence,
            });
        }
    }

    /** Send the waiting changes that match, together. */
    #flush(isSent: (change: Advance) => boolean): void {
        const { sent = [], waiting = [] } = Object.groupBy(this.#changes, (change) =>
            isSent(change) ? "sent" : "waiting",
        );
        this.#changes = waiting;
        if (sent.length > 0) {
            this.#notify(sent);
        }
    }

    /** Send changes in one frame, untraced where no value is new. */
    #notify(changes: Advance[]): void {
        const frame: ChannelFrame = { kind: "advance", to: this.#party, changes };
        const items = itemsOf(changes);
        if (items === undefined) {
            this.#environment.telemetry.untraced(() => this.#channel.notify(frame));
        } else {
            const sent = this.#scope.span(
                "destack.channel.value",
                { [ITEMS_ATTRIBUTE]: items },
                () => this.#channel.notify(frame),
            );
            sent.catch((error: unknown) => globalThis.reportError(error));
        }
    }
}

/** A party's mutation open at the serving node, until it commits or cancels. */
interface ChannelMutation {
    /** The replica the mutation writes to. */
    readonly replica: ObjectReplica;
    /** The mutation the invokes predict in. */
    readonly mutation: MutationContext;
    /** Resolves to queue the mutation, rejects to drop it. */
    readonly closed: PromiseWithResolvers<void>;
}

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
    /** The node serving the channel, absent while none does, as the base keeps it. */
    #node: string | undefined;
    /** Settles once a node serves the channel, renewed each time it stops, as the base keeps it. */
    #serving = Promise.withResolvers<void>();
    /** The party whose channel this one shares, absent for the party that joined the channel. */
    readonly #base: ObjectChannel | undefined;
    /** The parties sharing this one's channel, by party, which its listener hands their frames. */
    readonly #parties = new Map<string, ObjectChannel>();
    /** The position each of the party's follows last published, by the follow's closing. */
    readonly #positions = new Map<AbortController, LogPosition>();
    /** The predictions waiting for the party's follows to publish their positions. */
    readonly #waiting = new Set<{ readonly position: LogPosition; readonly run: () => void }>();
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
    /** Log the party's stalls. */
    readonly #instruments: TelemetryScope;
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
        this.#instruments = TelemetryScope.of(import.meta.destack.package, environment.telemetry);

        // share another party's channel, whose listener hands this one its frames
        if ("base" in channel) {
            this.#base = channel.base;
            this.#channel = channel.base.#channel;
            this.connection = channel.base.connection;
            this.sync = channel.base.sync;
        }
        // else listen for every party sharing the channel, then ask whether a node serves
        else {
            this.#base = undefined;
            this.connection = new Observable<ObjectConnectionState>(
                ObjectConnectionState.connecting,
            );
            this.sync = new Observable<ObjectSync>(ObjectSync.connecting);
            this.#channel = ObjectChannel.#propagate(
                channel,
                (to) => to === party || to === PARTIES || this.#parties.has(to),
                (error) => {
                    // refuse a node of another format, and report it
                    this.fail(error);
                    globalThis.reportError(error);
                },
                TelemetryScope.of(import.meta.destack.package, environment.telemetry),
                environment.telemetry,
            );
            this.#channel.listen({ receive: (frame) => this.#route(frame) });
            this.#channel.notify({ kind: "probe" });
        }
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

    /** Serve a node's remote to every party of a channel, until stopped. */
    static serve(
        channel: Channel<unknown>,
        node: Pick<ObjectReplica, "$sync"> & Pick<DeviceReplica, "$export">,
        remote: ObjectRemote,
        environment: Environment,
        replicas: (scope: string) => Promise<DeviceReplica>,
        ended: PartyEnd,
    ): () => Promise<void> {
        // answer each send and probe, tracing each answer, and abort a send its party abandons
        const scope = TelemetryScope.of(import.meta.destack.package, environment.telemetry);
        const typed = ObjectChannel.#propagate(
            channel,
            (to) => to === NODE,
            (error) => globalThis.reportError(error),
            scope,
            environment.telemetry,
        );
        const trace = traceCalls("server", CHANNEL_SYSTEM, environment);
        const tasks = new TaskGroup();
        const running = new Map<string, AbortController>();
        const parties: ChannelHost["parties"] = new Map();
        const mutations = new Map<string, ChannelMutation>();
        const predictions: ChannelHost["predictions"] = new Set();
        const ephemerals: ChannelHost["ephemerals"] = new Map();
        const stop = typed.listen({
            receive: (frame) => {
                // answer a probe
                if (frame.kind === "probe") {
                    typed.notify(serving());
                }
                // answer a send
                else if (frame.kind === "send") {
                    const key = `${frame.from} ${frame.id}`;
                    const answering = tasks.run(async (signal) => {
                        try {
                            await trace(
                                [frame.send.verb],
                                () =>
                                    ObjectChannel.#answer(
                                        typed,
                                        frame,
                                        {
                                            remote,
                                            replicas,
                                            node,
                                            parties,
                                            mutations,
                                            predictions,
                                            ephemerals,
                                            ended,
                                            tasks,
                                            scope,
                                        },
                                        signal,
                                    ),
                                { labels: ObjectChannel.#labels(frame.send) },
                            );
                        } finally {
                            running.delete(key);
                        }
                    });
                    running.set(key, answering);
                }
                // abort an abandoned one
                else if (frame.kind === "abort") {
                    running.get(`${frame.from} ${frame.id}`)?.abort();
                }
            },
        });
        // tell the parties the node and its sync
        const id = Uuid.v7(environment);
        const serving = (): ChannelFrame => ({ kind: "serving", node: id, sync: node.$sync.value });
        const watching = tasks.run(async (signal) => {
            for await (const value of node.$sync.watch(signal)) {
                typed.notify({ kind: "serving", node: id, sync: value });
            }
        });

        // stop after telling the parties each prediction the node made
        return async () => {
            // stop telling the node's state, take no more sends and abort the open answers
            watching.abort();
            stop();
            const closed = tasks.close();
            closed.catch(() => undefined);

            // tell it stopped once its predictions are told, so the next node repeats none of them
            await Promise.allSettled(predictions);
            typed.notify({ kind: "stopped" });
            await closed;
        };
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

    /** Hold more object types in a scope's replica at the node, describing the unknown ones. */
    async declare(
        scope: string,
        types: readonly sync.ObjectTypeReference[],
        known: readonly string[],
    ): Promise<ObjectDescription[]> {
        const answer = await this.#send({
            verb: "declare",
            scope,
            types: [...types],
            known: [...known],
        });

        return schema.array(ObjectDescription).parse(answer);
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
        if (object.storage !== "ephemeral" && object.storage !== "local") {
            this.#queue(scope, mutation);
        }

        // take the node's prediction, then the home's answer
        const predicted = Promise.withResolvers<unknown>();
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
        let shown = Promise.resolve();
        const answered = this.#send(send, {
            advance: (advance) => {
                // resolve the prediction once the party's follows show it
                advanced ??= advance;
                shown = new Promise((resolve) => {
                    this.#after(advance.position, () => {
                        predicted.resolve(advance.value);
                        resolve();
                    });
                });
            },
            repeat: () => ({ ...send, stage: advanced === undefined ? "sent" : "predicted" }),
        }).then(async (answer) => {
            // take the prediction for an answer only an ended node had, and the answer for a prediction
            const value = answer ?? advanced?.value ?? null;
            if (advanced === undefined) {
                predicted.resolve(value);
            }

            // answer once the party's follows show the last advance, which may be a later node's
            await shown;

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
        this.#queue(scope, id);
        const calls: SendOf<"invoke">[] = [];
        const predictedThere = Promise.withResolvers<void>();
        let opened = Promise.withResolvers<void>();
        let stage: MutationStage = "sent";
        let end: SendOf<"commit" | "cancel"> | undefined;
        const settled = this.#send(
            { verb: "mutation", scope, mutation: id, stage: "new", types: [] },
            {
                // open for invokes, then predicted once the party's follows show the prediction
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
                advance: (advance) => {
                    stage = "predicted";
                    this.#after(advance.position, () => predictedThere.resolve());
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
            const answered = this.#send(
                { verb, scope },
                {
                    advance: (advance) =>
                        this.#after(advance.position, () =>
                            predicted.resolve(schema.boolean().parse(advance.value)),
                        ),
                },
            ).then((value) => schema.boolean().parse(value));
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
                const entry = await this.#send({ verb: "latest", scope, state });

                return entry === null ? undefined : UndoEntry.parse(entry);
            },
            watch: (signal) =>
                iterate({ verb: "history", scope }, signal, (take) => ({
                    value: (value) => take(history.parse(value)),
                })),
            listen: (listener) => {
                const listeners = this.#listeners.get(scope) ?? new Set();
                this.#listeners.set(scope, listeners.add(listener));

                return () => void listeners.delete(listener);
            },
        };
    }

    /** Tell a scope's undo listeners of a mutation queued through the node. */
    #queue(scope: string, mutation: string): void {
        for (const listener of this.#listeners.get(scope) ?? []) {
            listener(mutation);
        }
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

    /** Follow a search of one scope at the node, adding its hits' types here. */
    hits(
        scope: string,
        add: (
            described: readonly ObjectDescription[],
            references: readonly sync.ObjectTypeReference[],
        ) => void,
        known: readonly string[],
        text: string,
        options: SearchOptions,
    ): Subscription<SearchResult> {
        // refer to each type by package and name
        const { types, limit, where, typos, sort, includeArchived, includeDeleted, facets, boost } =
            options;
        const send: Send = {
            verb: "hits",
            known: [...known],
            scope,
            text,
            ...(types === undefined
                ? {}
                : {
                      types: types.map((type) => ({ package: type.package.id, object: type.name })),
                  }),
            limit,
            ...(where === undefined ? {} : { where }),
            ...(typos === undefined ? {} : { typos }),
            ...(sort === undefined ? {} : { sort }),
            ...(includeArchived === undefined ? {} : { includeArchived }),
            ...(includeDeleted === undefined ? {} : { includeDeleted }),
            ...(facets === undefined ? {} : { facets }),
            ...(boost === undefined ? {} : { boost }),
        };

        return this.#live(send, (value) => {
            // add the hits' types as the node describes them
            const { types: described, ...result } = SEARCH_RESULT.parse(value);
            const references = result.hits.map(({ reference: { packageId, type } }) => ({
                packageId,
                type,
            }));
            add(described, references);

            return result;
        });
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
                // give the value to the observers, then publish the position, so predictions show
                const value =
                    "value" in advance
                        ? parse(advance.value)
                        : present(subject.latest, "the query's value").value;
                subject.next({
                    value,
                    position: advance.position,
                    isComplete: advance.isComplete,
                });
                this.#positions.set(closing, advance.position);
                this.#settle();
                if (advance.isComplete) {
                    first.resolve();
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
        ).finally(() => {
            // stop publishing once it ends
            this.#positions.delete(closing);
            this.#settle();
        });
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

    /** Run a callback once every follow of the party published a position at or past one. */
    #after(position: LogPosition, run: () => void): void {
        // wait for the follows, warning once of the ones still before it after a stall
        const waiting = { position, run };
        this.#waiting.add(waiting);
        this.#environment.clock.setTimeout(() => {
            if (this.#waiting.has(waiting)) {
                const lagging = [...this.#positions.values()].filter((followed) =>
                    LogPosition.isAfter(position, followed),
                );
                this.#instruments.log.warn("destack.channel.prediction.stalled", {
                    "destack.position.sequence": position.sequence,
                    "destack.channel.lagging": lagging.length,
                    "destack.channel.lagging.sequences": lagging
                        .map((followed) => String(followed.sequence))
                        .join(" "),
                });
            }
        }, PREDICTION_STALL);
        this.#settle();
    }

    /** Run each waiting callback whose position every follow of the party passed. */
    #settle(): void {
        for (const waiting of this.#waiting) {
            const isShown = [...this.#positions.values()].every(
                (followed) => !LogPosition.isAfter(waiting.position, followed),
            );
            if (isShown) {
                this.#waiting.delete(waiting);
                waiting.run();
            }
        }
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

    /** Hand something to an open send, abandoning the send when its handler fails. */
    #take(id: number, hand: (open: OpenSend) => void): void {
        const open = this.#open.get(id);
        try {
            if (open !== undefined) {
                hand(open);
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
            signal?.removeEventListener("abort", abandon);
        }
    }

    /** Take the node's presence for every party, or hand an answer to the party it answers. */
    #route(frame: ChannelFrame): void {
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

    /** Fail every party's open and later sends. */
    fail(error: unknown): void {
        // fail the waiting and later sends at the joining party
        const base = this.#base ?? this;
        base.#serving.reject(error);
        base.#serving = Promise.withResolvers<void>();
        base.#serving.reject(error);
        base.#serving.promise.catch(() => {});

        // fail the open sends of every party
        for (const party of [base, ...base.#parties.values()]) {
            for (const open of party.#open.values()) {
                open.fail(error);
            }
            party.#open.clear();
        }
    }

    /** Send once a node serves, sending every party's open reads and mutations to a new one. */
    #serve(frame: Extract<ChannelFrame, { readonly kind: "serving" }>, isNew: boolean): void {
        // let the waiting sends go
        this.#node = frame.node;
        this.#serving.resolve();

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
        // take a page, a value, an answer or a failure of this party's open send
        if (
            (frame.kind === "page" ||
                frame.kind === "value" ||
                frame.kind === "answer" ||
                frame.kind === "fail") &&
            frame.to === this.party
        ) {
            const open = this.#open.get(frame.id);
            if (frame.kind === "page") {
                this.#take(frame.id, (each) => each.page(frame.page));
            } else if (frame.kind === "value") {
                this.#take(frame.id, (each) => each.value(frame.value));
            } else if (frame.kind === "answer") {
                this.#open.delete(frame.id);
                open?.answer(frame.value);
            } else {
                this.#open.delete(frame.id);
                open?.fail(Failure.error(frame.failure));
            }
        }
        // take what a commit changed for each of this party's sends
        else if (frame.kind === "advance" && frame.to === this.party) {
            for (const change of frame.changes) {
                this.#take(change.id, (open) => open.advance(change));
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

    /** Record the ephemeral object a party creates or deletes, to delete it with the party. */
    static #recordEphemeral(
        host: ChannelHost,
        party: string,
        replica: ObjectReplica,
        object: ObjectType,
        call: { readonly method: string; readonly input: JsonObject; readonly answer: unknown },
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
        const known = host.ephemerals.get(party);

        // forget one the party deletes
        if (kind === "delete") {
            known?.delete(key);
        }
        // record one it creates, waiting for its end from the first
        else {
            const objects = known ?? new Map<string, () => PromiseLike<unknown>>();
            objects.set(key, () => replica.$call(object, "delete", { id }));
            if (known === undefined) {
                host.ephemerals.set(party, objects);
                host.tasks.run((signal) => ObjectChannel.#endParty(host, party, signal));
            }
        }
    }

    /** Delete a party's ephemeral objects once it ends. */
    static async #endParty(
        { ephemerals, ended, scope }: ChannelHost,
        party: string,
        signal: AbortSignal,
    ): Promise<void> {
        // take its objects once it ended
        await ended(party, signal);
        const objects = ephemerals.get(party) ?? new Map<string, () => PromiseLike<unknown>>();
        ephemerals.delete(party);

        // delete them, except one the party's own last call deleted meanwhile
        const deletes = [...objects.values()].map(async (remove) => await remove());
        for (const deleted of await Promise.allSettled(deletes)) {
            if (
                deleted.status === "rejected" &&
                !signal.aborted &&
                Failure.of(deleted.reason).reason !== "OBJECT_NOT_FOUND"
            ) {
                scope.captureException(deleted.reason, { isEscaped: true });
            }
        }
    }

    /** Answer one send with the node's remote as the principal. */
    static async #answer(
        channel: Channel<ChannelFrame>,
        frame: Extract<ChannelFrame, { readonly kind: "send" }>,
        host: ChannelHost,
        signal: AbortSignal,
    ): Promise<void> {
        const { from: to, id, send } = frame;
        const { remote, replicas, node, mutations, scope } = host;
        try {
            // stream the pages, then end
            if (send.verb === "stream") {
                for await (const page of remote.stream(send.subscription, signal)) {
                    channel.notify({ kind: "page", to, id, page });
                }
                channel.notify({ kind: "answer", to, id, value: null });
            }
            // hold more types in the scope's replica, answering how they are described
            else if (send.verb === "declare") {
                const replica = await replicas(send.scope);
                await replica.$declare(send.types);
                const described = replica.$store.types(send.types, new Set(send.known));
                channel.notify({ kind: "answer", to, id, value: described });
            }
            // stream a read's values from the scope's node until abandoned
            else if (
                send.verb === "rows" ||
                send.verb === "results" ||
                send.verb === "hits" ||
                send.verb === "check"
            ) {
                const replica = await ObjectChannel.#replica(send, replicas);
                const party = ObjectChannel.#party(channel, to, host, replica.$environment);
                const followed = { frame, party, replica, signal };
                const following =
                    send.verb === "rows"
                        ? ObjectChannel.#follow(
                              followed,
                              ObjectChannel.#rows(send, replica),
                              ObjectChannel.#rowChanges(),
                          )
                        : send.verb === "hits"
                          ? ObjectChannel.#follow(
                                followed,
                                ObjectChannel.#hits(send, replica),
                                ObjectChannel.#hitChanges(replica, send.known),
                            )
                          : ObjectChannel.#follow(
                                followed,
                                ObjectChannel.#followed(send, replica),
                                ObjectChannel.#wholeChanges(),
                            );
                await following;
            }
            // send a read's value once, then end
            else if (send.verb === "find" || send.verb === "get" || send.verb === "measure") {
                const replica = await ObjectChannel.#replica(send, replicas);
                const { object: name, package: packageId, ...query } = send.query;
                const object = ObjectChannel.#object(replica, packageId, name);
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
                const replica = await ObjectChannel.#replica(send, replicas);
                if (await ObjectChannel.#isQueued(send, replica)) {
                    await ObjectChannel.#resume(channel, frame, host, replica, send, signal);
                    return;
                }
                const object = ObjectChannel.#object(replica, send.package, send.object);

                // send the prediction at its position, unless the node stops before it
                signal.throwIfAborted();
                const submission = replica.$call(object, send.method, send.input, send.mutation);
                await ObjectChannel.#predict(host, async () => {
                    const value = await scope.span(
                        "destack.channel.predict",
                        {},
                        () => submission.predicted,
                    );
                    await ObjectChannel.#advance(channel, frame, host, replica, { value }, signal);
                });

                // send the home's answer
                const answered = await abortable(Promise.resolve(submission), signal);

                // delete an ephemeral object once its party ends
                if (object.storage === "ephemeral") {
                    const { method, input } = send;
                    ObjectChannel.#recordEphemeral(host, to, replica, object, {
                        method,
                        input,
                        answer: answered,
                    });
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
                const replica = await ObjectChannel.#replica(send, replicas);
                const object = ObjectChannel.#object(replica, send.package, send.object);
                const value = await replica.$ask(object, send.method, send.input);
                channel.notify({
                    kind: "answer",
                    to,
                    id,
                    value: schema.json().parse(value ?? null),
                });
            }
            // open a mutation, predicting the party's invokes as one mutation until it commits
            else if (send.verb === "mutation") {
                const replica = await ObjectChannel.#replica(send, replicas);
                if (await ObjectChannel.#isQueued(send, replica)) {
                    await ObjectChannel.#resume(channel, frame, host, replica, send, signal);
                    return;
                }

                // drop it once its party abandons it or the node stops
                const closed = Promise.withResolvers<void>();
                closed.promise.catch(() => undefined);
                const drop = () => closed.reject(signal.reason);
                signal.addEventListener("abort", drop, { once: true });

                // predict the party's calls until it commits
                const submission = replica.$mutation(async (mutation) => {
                    mutations.set(send.mutation, { replica, mutation, closed });
                    channel.notify({ kind: "value", to, id, value: "open" });
                    await closed.promise;
                }, send.mutation);

                // send the prediction's position, then the home's answer
                await ObjectChannel.#predict(host, async () => {
                    await submission.predicted.finally(() => mutations.delete(send.mutation));
                    await ObjectChannel.#advance(channel, frame, host, replica, {}, signal);
                });
                await abortable(Promise.resolve(submission), signal);
                channel.notify({ kind: "answer", to, id, value: null });
            }
            // predict one call of a party's open mutation
            else if (send.verb === "invoke") {
                const open = present(mutations.get(send.mutation), `mutation '${send.mutation}'`);
                const object = ObjectChannel.#object(open.replica, send.package, send.object);
                const value = await open.mutation.call(object, send.method, send.input);
                channel.notify({
                    kind: "answer",
                    to,
                    id,
                    value: schema.json().parse(value ?? null),
                });
            }
            // end a party's mutation, queueing its mutation or dropping it
            else if (send.verb === "commit" || send.verb === "cancel") {
                const open = present(mutations.get(send.mutation), `mutation '${send.mutation}'`);
                if (send.verb === "commit") {
                    open.closed.resolve();
                } else {
                    open.closed.reject(new Error("the party cancelled the mutation"));
                }
                channel.notify({ kind: "answer", to, id, value: null });
            }
            // undo or redo the person's latest group, answering its prediction, then its home's answer
            else if (send.verb === "undo" || send.verb === "redo") {
                const replica = await replicas(send.scope);
                const undoStack = replica.$undoStack;
                const submission = send.verb === "undo" ? undoStack.undo() : undoStack.redo();
                const predicted = await submission.predicted;
                await ObjectChannel.#advance(
                    channel,
                    frame,
                    host,
                    replica,
                    { value: predicted },
                    signal,
                );
                const value = await abortable(Promise.resolve(submission), signal);
                channel.notify({ kind: "answer", to, id, value });
            }
            // close the open group, or read the latest entry in a state
            else if (send.verb === "close" || send.verb === "latest") {
                const { $undoStack: undoStack } = await replicas(send.scope);
                const value =
                    send.verb === "close"
                        ? await undoStack.close().then(() => null)
                        : schema.json().parse((await undoStack.latest(send.state)) ?? null);
                channel.notify({ kind: "answer", to, id, value });
            }
            // answer a scope's chain at the scope's node
            else if (send.verb === "chain") {
                const chain = await (await replicas(send.scope)).$chain(send.of);
                channel.notify({ kind: "answer", to, id, value: [...chain] });
            }
            // answer once the scope's node has the caller's access rows
            else if (send.verb === "ready") {
                await (
                    await replicas(send.scope)
                ).$ready;
                channel.notify({ kind: "answer", to, id, value: null });
            }
            // remove a refused change at the scope's node
            else if (send.verb === "dismiss") {
                await (await replicas(send.scope)).$dismiss(send.mutation);
                channel.notify({ kind: "answer", to, id, value: null });
            }
            // push a failing or a refused change again at the scope's node
            else if (send.verb === "retry") {
                await (await replicas(send.scope)).$retry(send.mutation);
                channel.notify({ kind: "answer", to, id, value: null });
            }
            // store a party's telemetry at the node until delivered
            else if (send.verb === "export") {
                await node.$export(send.signal, ENCODER.encode(send.body));
                channel.notify({ kind: "answer", to, id, value: null });
            }
            // stream what the person can undo and redo until abandoned
            else if (send.verb === "history") {
                const { $undoStack: undoStack } = await replicas(send.scope);
                for await (const value of undoStack.watch(signal)) {
                    channel.notify({ kind: "value", to, id, value });
                }
                channel.notify({ kind: "answer", to, id, value: null });
            }
            // answer any other verb
            else {
                const value = await ObjectChannel.#run(send, remote);
                channel.notify({ kind: "answer", to, id, value });
            }
        } catch (error) {
            // log and answer the failure
            if (!signal.aborted) {
                const failure = Failure.of(error);
                scope.log.warn("destack.channel.failed", {
                    "destack.channel.verb": send.verb,
                    ...("scope" in send ? { "destack.scope.id": send.scope } : {}),
                    ...Failure.attributes(failure),
                });
                channel.notify({ kind: "fail", to, id, failure });
            }
        }
    }

    /** Send frames with their trace, and take each traced one in a span below its sender's. */
    static #propagate(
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
                                        span.setAttribute(ITEMS_ATTRIBUTE, itemsOf(frame.changes));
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

    /** Find the follows of a party, recording them until it ends. */
    static #party(
        channel: Channel<ChannelFrame>,
        id: string,
        { parties, ended, tasks, scope }: PartyHost,
        environment: Environment,
    ): PartyFollows {
        // take the recorded ones
        const known = parties.get(id);
        if (known !== undefined) {
            return known;
        }

        // record none at first
        const party = new PartyFollows(channel, id, environment, scope);
        parties.set(id, party);
        tasks.run(async (signal) => {
            await ended(id, signal);
            parties.delete(id);
        });

        return party;
    }

    /** Send a party its prediction at its commit's position, and beat the party's follows. */
    static async #advance(
        channel: Channel<ChannelFrame>,
        frame: Extract<ChannelFrame, { readonly kind: "send" }>,
        host: PartyHost,
        replica: DeviceReplica,
        predicted: { readonly value?: unknown },
        signal: AbortSignal,
    ): Promise<void> {
        // send the prediction at the latest commit's position, at or past the prediction's own
        const { from: to, id } = frame;
        const position = await replica.$database.log.position();
        const change = { id, position, isComplete: true, ...predicted };
        channel.notify({ kind: "advance", to, changes: [change] });

        // make each of the party's follows decide at the position, so the party sees it
        const party = ObjectChannel.#party(channel, to, host, replica.$environment);
        await party.beat(position, signal);
    }

    /** Run a prediction and tell its party, which the node waits for before it stops. */
    static async #predict(
        { predictions }: Pick<ChannelHost, "predictions">,
        run: () => Promise<void>,
    ): Promise<void> {
        const predicting = run();
        predictions.add(predicting);
        await predicting.finally(() => predictions.delete(predicting));
    }

    /** Stream a read's positions from a node, each with its value once changed. */
    static async #follow<Value>(
        followed: {
            readonly frame: Extract<ChannelFrame, { readonly kind: "send" }>;
            readonly party: PartyFollows;
            readonly replica: DeviceReplica;
            readonly signal: AbortSignal;
        },
        live: Subscription<Value>,
        changes: (value: Value) => unknown,
    ): Promise<void> {
        // follow the read on the node, as long as its party keeps it, beaten by the party's writes
        const { frame, party, replica, signal } = followed;
        const { id } = frame;
        const { verb } = frame.send;
        const isEarly = verb === "rows" || verb === "hits";
        party.add(id, {
            replica,
            isAwaited: verb !== "hits",
            attributes: ObjectChannel.#labels(frame.send),
        });
        try {
            // wait until a measure or a check is whole, as a part of one misleads
            if (!isEarly) {
                await live.ready;
            }

            // send rows and hits as they arrive
            let last: { readonly value: Value } | undefined;
            for await (const { value, position, isComplete } of Subscription.watch(live, signal)) {
                // skip an incomplete measure or check
                const latest = party.position;
                if (!isComplete && !isEarly) {
                    party.skip(id);
                }
                // decide again at the party's latest position when the read stands before it
                else if (latest !== undefined && LogPosition.isAfter(latest, position)) {
                    await replica.$beat(latest, signal);
                }
                // send each position, with what changed since the last value sent
                else {
                    const changed =
                        last !== undefined && value === last.value ? undefined : changes(value);
                    last = { value };
                    party.send({
                        id,
                        position,
                        isComplete,
                        ...(changed === undefined ? {} : { value: changed }),
                    });
                }
            }
        } finally {
            party.delete(id);
            await live.close();
        }
    }

    /** Reduce a search's result to a changed one, with each type of its hits the first time. */
    static #hitChanges(
        replica: DeviceReplica,
        known: readonly string[],
    ): (result: SearchResult) => unknown {
        const changes = ObjectChannel.#wholeChanges();
        const sent = new Set(known);

        return (result) => {
            // send nothing for the same result
            if (changes(result) === undefined) {
                return undefined;
            }

            // describe the types of the hits, and those they refer to, once each
            const references = result.hits
                .map(({ reference: { packageId, type } }) => ({ packageId, type }))
                .filter((type) => !sent.has(sync.ObjectTypeReference.key(type)));
            const types = references.length === 0 ? [] : replica.$store.types(references, sent);
            for (const type of types) {
                sent.add(ObjectDescription.key(type));
            }

            return { ...result, types };
        };
    }

    /** Reduce a query's rows to their keys and the new or changed rows, none when unchanged. */
    static #rowChanges(): (rows: readonly FindResult[]) => RowChange | undefined {
        let sent:
            | { readonly order: readonly string[]; readonly rows: ReadonlyMap<string, string> }
            | undefined;

        return (found) => {
            // clone only the changed rows
            const order: string[] = [];
            const rows: JsonObject[] = [];
            const next = new Map<string, string>();
            for (const row of found) {
                const key = ObjectChannel.#key(row);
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
    static #wholeChanges(): (value: unknown) => unknown {
        let sent: string | undefined;

        return (value) => {
            // send it unless it equals the last value sent
            const json = JSON.stringify(value);
            const isSame = json === sent;
            sent = json;

            return isSame ? undefined : value;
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
                kept.set(ObjectChannel.#key(found), found);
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
    static #key(row: FindResult): string {
        const id = row["id"];
        if (typeof id !== "string") {
            throw new TypeError("a followed row has no identifier");
        }

        return id;
    }

    /** Label a send's span with the types and method it reaches, and a search's text length. */
    static #labels(send: Send): Attributes {
        // a search's types and how much it searches for
        if (send.verb === "hits") {
            return {
                "destack.object.type": (send.types ?? []).map((type) => type.object),
                "destack.search.length": send.text.length,
            };
        }
        // a call's type and method
        else if (send.verb === "ask" || send.verb === "mutate") {
            return { "destack.object.type": send.object, "destack.object.method": send.method };
        }
        // a read's type
        else if ("query" in send) {
            return { "destack.object.type": send.query.object };
        }
        // nothing to label
        else {
            return {};
        }
    }

    /** List the object types a send reads, by package and name. */
    static #types(send: ObjectSend): readonly { package: string; object: string }[] {
        // a search's types
        if (send.verb === "hits") {
            return send.types ?? [];
        }
        // a checked object's type
        else if (send.verb === "check") {
            return [{ package: send.check.packageId, object: send.check.type }];
        }
        // the types of a mutation's calls
        else if (send.verb === "mutation") {
            return send.types;
        }
        // a read's type
        else if ("query" in send) {
            return [send.query];
        }
        // a method's type
        else {
            return [send];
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

    /** Answer a mutation a node before this one queued, once its home settles it. */
    static async #resume(
        channel: Channel<ChannelFrame>,
        frame: Extract<ChannelFrame, { readonly kind: "send" }>,
        host: ChannelHost,
        replica: DeviceReplica,
        send: SendOf<"mutate" | "mutation">,
        signal: AbortSignal,
    ): Promise<void> {
        // wait for its outcome from before the party sees it
        const outcome = replica.$outcome(send.mutation);
        outcome.catch(() => undefined);
        if (send.verb === "mutation") {
            await ObjectChannel.#advance(channel, frame, host, replica, {}, signal);
        }

        // read the result of its one call, none where its home answered an ended node
        const [result] = (await abortable(outcome, signal)) ?? [];
        const value = send.verb === "mutate" ? schema.json().parse(result ?? null) : null;

        // send a call's position before its answer, so the party's follows show it first
        if (send.verb === "mutate") {
            await ObjectChannel.#advance(channel, frame, host, replica, { value }, signal);
        }
        channel.notify({ kind: "answer", to: frame.from, id: frame.id, value });
    }

    /** Read a send's replica and declare its missing types. */
    static async #replica(
        send: ObjectSend,
        replicas: ChannelHost["replicas"],
    ): Promise<DeviceReplica> {
        // declare the types the send reads that the replica lacks
        const types = ObjectChannel.#types(send);
        const replica = await replicas(send.scope);
        const missing = types.filter(
            (each) => ObjectChannel.#find(replica, each.package, each.object) === undefined,
        );
        if (missing.length > 0) {
            await replica.$declare(
                missing.map((each) =>
                    sync.ObjectTypeReference.parse({ packageId: each.package, type: each.object }),
                ),
            );
        }

        return replica;
    }

    /** Follow a read on a node, its values as the channel sends them. */
    static #followed(
        send: Extract<Send, { readonly verb: "results" | "check" }>,
        replica: DeviceReplica,
    ): Subscription<unknown> {
        // follow whether the caller has a permission on an object
        if (send.verb === "check") {
            return replica.$permits(send.check);
        }

        // follow the groups of one object type
        const { object, query } = ObjectChannel.#target(send, replica);

        return replica.$source.results(object, query);
    }

    /** Follow a search of the named types on a node. */
    static #hits(
        send: Extract<Send, { readonly verb: "hits" }>,
        replica: DeviceReplica,
    ): Subscription<SearchResult> {
        const { scope: _scope, verb: _verb, known: _known, text, types, ...options } = send;

        return replica.$search(text, {
            ...options,
            ...(types === undefined
                ? {}
                : {
                      types: types.map((type) =>
                          ObjectChannel.#object(replica, type.package, type.object),
                      ),
                  }),
        });
    }

    /** Follow the rows of one object type on a node. */
    static #rows(
        send: Extract<Send, { readonly verb: "rows" }>,
        replica: ObjectReplica,
    ): Subscription<readonly FindResult[]> {
        const { object, query } = ObjectChannel.#target(send, replica);

        return replica.$source.rows(object, query);
    }

    /** Read a followed send's object type on a node and its query. */
    static #target(
        send: Extract<Send, { readonly verb: "rows" | "results" }>,
        replica: ObjectReplica,
    ): {
        readonly object: ObjectType;
        readonly query: Omit<ObjectQueryInput, "object" | "package">;
    } {
        // find the type on the node, and keep the rest of the query
        const { object: name, package: packageId, ...query } = send.query;
        const object = ObjectChannel.#object(replica, packageId, name);

        return { object, query };
    }

    /** Find a node's object type by package and name. */
    static #find(replica: ObjectReplica, packageId: string, name: string): ObjectType | undefined {
        return replica.$objects.value.find(
            (type) => type.package.id === packageId && type.name === name,
        );
    }

    /** Find a node's object type by package and name, refusing one it lacks. */
    static #object(replica: ObjectReplica, packageId: string, name: string): ObjectType {
        const object = ObjectChannel.#find(replica, packageId, name);
        if (object === undefined) {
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
            return schema.json().parse(await remote.describe(send.scope));
        }
        // read the verified caller
        else if (send.verb === "caller") {
            return schema.json().parse(await remote.caller(send.scope));
        }
        // read a build's declarations
        else if (send.verb === "declarations") {
            const { scope, build, verb: _verb, ...kind } = send;

            return schema.json().parse(await remote.declarations(scope, build, kind));
        }
        // search on the server
        else if (send.verb === "search") {
            return schema.json().parse(await remote.search(send.request));
        }
        // describe object types
        else if (send.verb === "types") {
            return schema.json().parse(await remote.types(send.scope, send.types));
        }
        // send an event
        else {
            await remote.broadcast(send.scope, send.object, send.event);

            return null;
        }
    }

    /** Build the failure of a send the node could not answer, which the party retries. */
    static #unavailable(message: string): Error {
        return ObjectError.of("SERVER_UNAVAILABLE", message);
    }
}

/** Count the items of a frame's value: a change's new rows, a list's items, else one. */
function count(value: unknown): number {
    const isChange = typeof value === "object" && value !== null && "rows" in value;
    const items = isChange ? value.rows : value;

    return Array.isArray(items) ? items.length : 1;
}

/** Count the items of the new values among changes, undefined without any. */
function itemsOf(changes: readonly Advance[]): number | undefined {
    const values = changes.flatMap((change) => ("value" in change ? [count(change.value)] : []));

    return values.length === 0 ? undefined : values.reduce((sum, each) => sum + each, 0);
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
