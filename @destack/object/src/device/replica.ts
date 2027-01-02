import { SOURCE_LOCALIZATION, t } from "@destack/locale";
import { ValueType } from "../presentation/value.ts";
import type { Action } from "../declare/action.ts";
import type { ActionArguments } from "../declare/call.ts";
import type { ActionInputs } from "../declare/variable.ts";
import type { ActionContext } from "../declare/template.ts";
import { ObjectReplica } from "../client/replica.ts";
import { TextEdit, TextReplacement, TextSpan } from "../sequence/index.ts";
import { textChunkTable } from "../text/table.ts";
import { ObjectReference, type Item, Subject, RequestId } from "@destack/sync";
import { ObjectDescription } from "../object/description.ts";
import { TelemetryScope } from "@destack/telemetry";
import { ObjectError } from "../error/error.ts";
import {
    FindOptions,
    Change,
    count,
    eq,
    TABLE,
    Key,
    type Table,
    Condition,
    Namespace,
    type Extras,
    Predicate,
    Order,
    OrderBy,
    Row,
    type Scalar,
    Expression,
    LogPosition,
    Search,
    asc,
    lte,
    sql,
    type Select,
    DatabaseError,
} from "@destack/db";
import {
    BlobStore,
    type DatabaseConnection,
    type MigrateOptions,
    type RowChange,
    Transaction,
} from "@destack/db/database";
import {
    canonicalize,
    Digest,
    type DigestCrypto,
    Duration,
    found,
    type JsonObject,
    JsonValue,
    mapValues,
    nth,
    present,
    schema,
    Uuid,
    zip,
} from "@destack/schema";
import {
    ObjectConnectionSet,
    ObjectConnectionState,
    type ObjectRefusal,
    ObjectRemote,
    ObjectSync,
    Signer,
} from "../replica/remote.ts";
import type { ObjectConnection } from "../replica/connection.ts";
import { Replay } from "../audit/replay.ts";
import {
    accessGrant,
    AccessContext,
    accessTables,
    type Authorization,
    Caller,
    decisionTables,
    Grant,
    HIGHEST_ASSURANCE,
    PermissionReference,
    TableMapping,
} from "@destack/access";
import { replicaCaller } from "../replica/caller.ts";
import { Observable } from "../client/observable.ts";
import {
    Backoff,
    Deadline,
    Notify,
    OUTAGE_RETRY,
    Pipe,
    REQUEST_TIMEOUT_MILLISECONDS,
    RetryPolicy,
    TaskGroup,
    Throttle,
    waitAborted,
    type Clock,
    type CompressionPair,
    type Environment,
    abortable,
} from "@destack/environment";
import { OtlpExporter, type OtlpSend, type OtlpSignal } from "@destack/telemetry/otlp";
import {
    OTLP_DELIVERY_RETRY,
    OTLP_STORAGE_BYTES,
    REFUSED_EXPORT_CODES,
    otlpExport,
} from "./telemetry.ts";
import { DeviceCatalog, typeDeclaration } from "./catalog.ts";
import { Follower } from "../server/follower.ts";
import type { PackageId, PackageVersion } from "@destack/package";
import * as sync from "@destack/sync";
import * as dataflow from "@destack/sync/dataflow";
import { Failure } from "@destack/error";
import { Branch, type BranchChange, type BranchEntry, BranchType } from "../branch/index.ts";
import { UndoStack } from "../client/undo.ts";
import { StoredStep } from "../method/step.ts";
import { Method } from "../method/method.ts";
import { BatchItem } from "../method/record.ts";

import {
    PermissionDecision,
    type PermissionTarget,
    EPHEMERAL_PUBLICATION,
    EXTERNAL_PUBLICATION,
    ObjectQueryInput,
    DURABLE_PUBLICATION,
    type ObjectPublication,
} from "../replica/replica.ts";
import { ObjectKey, ObjectType, type PermissionOf } from "../object/object.ts";

import type { FindResult } from "../query/item.ts";
import { type Compilation, RelationGraph } from "../query/query.ts";
import { ObjectQuery, type QuerySnapshot, Subscription } from "../client/query.ts";

import { TextDocument } from "../client/text.ts";
import { QueryCache } from "../client/cache.ts";
import { MemoryBlobStorage } from "@destack/resource";
import { type NestedCall, ObjectStore } from "../server/store.ts";
import { STORE_TABLES } from "../stack/db.ts";
import { Outbox } from "../server/outbox.ts";
import { Shape, QUERY_TTL } from "../replica/shape.ts";
import { defineServer, type PackageSource } from "../server/implementation.ts";
import { Package } from "../declare/package.ts";
import type { ClientInspection } from "../client/inspection.ts";
import type { MemberItem, QuerySource, UnionEntry, UnionOptions } from "../client/union.ts";
import type { MutationContext, Writer } from "../client/submission.ts";
import {
    type Hit,
    SEARCH_LIMIT,
    SearchOptions,
    SearchRequest,
    type SearchResult,
} from "../client/search.ts";
import { SearchProjector } from "../search/projector.ts";
import { SearchIndex } from "../search/search.ts";
import { Submission } from "../client/submission.ts";
import { ObjectSource, ObjectCollection, type ObjectClient } from "../client/collection.ts";

/** The hexadecimal digest digits identifying a query: 64 bits, safe among a client's queries. */
const QUERY_NAME_LENGTH = 16;

/** The prefix of the followers of each of a client's live queries. */
const CLIENT_FOLLOWER = "client:";

/** The follower of the shapes that earlier clients left open. */
const LEFT_FOLLOWER = `${CLIENT_FOLLOWER}left`;

/** The stable follower of a scope's access rows across reloads. */
const ACCESS_FOLLOWER = "access";

/** The origin of a device's local objects, which no publication replicates to it. */
const LOCAL_ORIGIN = "local";

/** How long the local log retains changes: a minute, past any tab's catch-up. */
const LOCAL_LOG_RETENTION = { minutes: 1 } as const;

/** A digit, which a word of an identifier or a date has. */
const DIGIT = /\p{Nd}/u;

/** Milliseconds per second: the monotonic clock reads milliseconds, durations record seconds. */
const MILLISECONDS = 1000;

/** Gap between remote searches: 100 ms, under 60–120 ms typing cadence, cuts ~2–3 RPCs per word. */
const REMOTE_SEARCH_PAUSE = 100;

/** The parent an ephemeral call goes under, in the call's own scope. */
const ParentReference = sync.ObjectTypeReference.extend({ id: schema.string().min(1) });

/** The results of a pushed mutation's calls, in call order. */
const CALL_RESULTS = schema.array(schema.unknown());

/** A mutation's request: its identifier and the position of its next derived identifier. */
export interface MutationRequest {
    /** The mutation's request identifier. */
    readonly id: string;
    /** The position of the request's next derived identifier. */
    readonly position: number;
    /** The steps of the requests the mutation undoes, by request. */
    readonly requests?: ReadonlyMap<string, readonly StoredStep[]>;
}

/** How a client replicates one scope's objects in its local database. */
export interface ObjectClientOptions<Objects extends Readonly<Record<string, ObjectType>>> {
    /** The local database. */
    readonly database: DatabaseConnection;
    /** The object types to replicate, by key. */
    readonly objects: Objects;
    /** Extra object types already known locally, avoiding remote type lookups. */
    readonly known?: readonly ObjectType[];
    /** The plain local tables to migrate beside the objects' tables. */
    readonly tables?: readonly Table[];
    /** The scope's branch types, among the objects, to check out and edit branches. */
    readonly branch?: BranchType;
    /** The scope whose objects to replicate. */
    readonly scope: string;
    /** The calling principal. */
    readonly caller: Subject;
    /** The device the database lives on, whose partition stores local objects scoped to devices. */
    readonly device?: Subject;
    /** Where local objects live: served here by default, or followed from the remote. */
    readonly local?: "served" | "followed";
    /** The node the client follows and writes through, such as its machine or device. */
    readonly remote: ObjectRemote;
    /** Open the node toward each followed scope's home, the remote for every scope by default. */
    readonly publisher?: (home: string) => ObjectRemote;
    /** The environment the client runs in, whose clock compacts its log and decides access. */
    readonly environment: Environment;
    /** How often merged changes arrive, such as for a background tab. */
    readonly refresh?: { readonly every: Duration };
    /** The most replicated rows, absent to delete the rows of closed queries. */
    readonly storage?: { readonly rows: number };
    /** How long the local log retains changes, a minute by default. */
    readonly log?: { readonly retention: Duration };
    /** Run before opening the client changes the database's tables. */
    readonly beforeApply?: MigrateOptions["beforeApply"];
    /** How transient failures retry, over the defaults. */
    readonly retry?: Partial<RetryPolicy>;
    /** The most mutations one push sends, the server's most by default. */
    readonly push?: { readonly mutations: number };
    /** Wait until a party writing through this client closes, such as a tab of a device. */
    readonly closed?: (origin: string, signal: AbortSignal) => Promise<void>;
}

/** A device replica with each object type's collection by its known key. */
export type DeviceClient<
    Objects extends Readonly<Record<string, ObjectType>> = Readonly<Record<string, ObjectType>>,
> = string extends keyof Objects
    ? DeviceReplica<Objects>
    : DeviceReplica<Objects> & ObjectClient<Objects>;

/** The options of a mutation. */
export interface MutationOptions {
    /** The mutation's identifier. */
    readonly id: string;
    /** The installation acting for the person, absent for the client's own. */
    readonly actor: Subject | undefined;
    /** Stops waiting for the home's answer to elevated calls, only the client's end by default. */
    readonly signal?: AbortSignal;
}

/** One scope's objects on this device, over its database. */
export class DeviceReplica<
    Objects extends Readonly<Record<string, ObjectType>> = Readonly<Record<string, ObjectType>>,
> implements ObjectReplica<Objects> {
    /** The local database with the replica and the queued mutations. */
    readonly $database: DatabaseConnection;
    /** The relations between the object types the client replicates, text types among them. */
    #relations: RelationGraph;
    /** The object types the client replicates, with the text types serving their texts. */
    readonly $objects: Observable<readonly ObjectType[]>;
    /** Read over the local replica and call the client's methods, for collections and tabs. */
    readonly $source: ObjectSource;
    /** Never aborts: a device takes changes until it closes. */
    readonly $end = new AbortController().signal;
    /** The scope whose objects the client replicates. */
    readonly $scope: string;
    /** The calling principal. */
    readonly $caller: Subject;
    /** The principals whose partitions store the client's local objects: caller and client. */
    readonly #owners: readonly Subject[];
    /** The replica of the scope's durable objects. */
    $replica: dataflow.Replica;
    /** The replica of the scope's ephemeral objects, absent when the client has none. */
    #ephemeral: dataflow.Replica | undefined;
    /** The replica of the scope's external objects, absent when the client has none. */
    #external: dataflow.Replica | undefined;
    /** Where each table's rows come from, and the replica of each publication. */
    #routes: Routes;
    /** The client's last declaration. */
    #declaration: Promise<void> = Promise.resolve();
    /** The keys of the types that unsettled declarations requested. */
    readonly #requests = new Set<string>();
    /** The last migration of a base client's store. */
    #migration: Promise<void> = Promise.resolve();
    /** The base client's clients by scope, itself among them. */
    readonly #clients = new Set<DeviceReplica>();
    /** The replica of the access rows the caller's checks read along the scope chain. */
    readonly $access: dataflow.Replica;
    /** The running decisions of what the caller may do, by object and log position. */
    readonly #decisions = new Map<string, Promise<PermissionDecision>>();
    /** The node's queued mutations, predicted here and pushed to the remote. */
    readonly #outbox: Outbox;
    /** The scope's branch types, absent for a client without branches. */
    readonly $branch: BranchType | undefined;
    /** The checked-out branch and its rows, followed into the replica. */
    #branchFollows: readonly Subscription<readonly Item[]>[] = [];
    /** The party's undo and redo stacks. */
    readonly $undoStack: UndoStack;
    /** The undo stacks of this device replica and its scoped views. */
    readonly #undoStacks: Set<UndoStack>;
    /** The party the client queues its mutations as: its caller, as the outbox keys parties. */
    readonly $party: string;
    /** The node the client follows and writes through, such as its machine or device. */
    readonly #remote: ObjectRemote;
    /** The store of the client's node, which runs its predictions and its local objects' calls. */
    readonly $store: ObjectStore;
    /** Whether the local objects live at the remote, as a tab's live at its device. */
    readonly #isLocalFollowed: boolean;
    /** The local feed of watched queries. */
    readonly #local: dataflow.Feed;
    /** The options the client opened with, which its scope clients derive theirs from. */
    readonly #options: ObjectClientOptions<Objects>;
    /** The client whose store this client shares, absent for the client owning its store. */
    readonly #base: DeviceReplica | undefined;
    /** The types of every client over this client's store. */
    #types: readonly ObjectType[];
    /** The types the clients over this client's store declared. */
    readonly #catalog: DeviceCatalog;
    /** Stop failing the open queries on the store's refusals and the connection's lasting ones. */
    readonly #stopListening: () => void;
    /** The writes of the verified caller as the remote comes online, which closing awaits. */
    #callerWrite: Promise<void> = Promise.resolve();
    /** The environment the client runs in: its clock, network and randomness. */
    readonly $environment: Environment;
    /** Aborts outcome waits, lookups and watches on close. */
    readonly #closing = new AbortController();
    /** Ends a round at each stored OTLP export, waking the delivery. */
    readonly #exported = new Notify();
    /** The connections of the remotes the store uses, shared with the scopes' clients. */
    readonly #connections: ObjectConnectionSet;
    /** The store's sync, shared by its clients. */
    readonly $sync: Observable<ObjectSync>;
    /** The client's live queries, shared by their readers and kept live a while after the last. */
    readonly #queries: QueryCache;
    /** The refusal the queries open now fail with once the source refuses a follow for good. */
    #refusal = new FollowRefusal();
    /** The remote's refusal of the connection for good, which fails replicated types' follows. */
    #connectionRefusal = new FollowRefusal();
    /** The wait for the verified caller and the caller's access rows. */
    #accessWait: Promise<void> | undefined;
    /** The follower name following this scope's access rows, set once. */
    #accessFollower: string | undefined;
    /** The open followed queries. */
    readonly #subscriptions = new Set<OpenFollow>();
    /** The unfollows of closed queries still under way. */
    readonly #unfollows = new Set<Promise<void>>();
    /** The running removals of outdated rows. */
    readonly #discards = new Set<Promise<void>>();
    /** The live stored types per scope at open, cleared for a scope once written. */
    readonly #live: Map<string, readonly sync.ObjectTypeReference[]>;
    /** The client's captures, on the environment's telemetry. */
    readonly #instruments: TelemetryScope;
    /** The seconds each live query read of the replica takes. */
    readonly #reads;
    /** Paces rapid typed remote searches so superseded keystrokes cancel. */
    readonly #searchThrottle: Throttle;

    /** Replicate one scope's objects in a local database, over a base client's store when given. */
    private constructor(
        options: ObjectClientOptions<Objects>,
        catalog: DeviceCatalog,
        stored: readonly ObjectType[],
        live: Map<string, readonly sync.ObjectTypeReference[]>,
        base?: DeviceReplica,
    ) {
        // declare the client's tables
        this.$database = options.database;
        this.#options = options;
        this.#base = base;
        (base ?? this).#clients.add(this);
        this.#types = [...Object.values(options.objects), ...stored];
        this.#catalog = catalog;
        this.#live = base === undefined ? live : base.#live;
        this.$database.state.declare(DeviceReplica.tables(options.objects));

        // store the options, refusing a push larger than the server takes
        this.$environment = options.environment;
        this.#instruments = TelemetryScope.of(
            import.meta.destack.package,
            options.environment.telemetry,
        );
        this.#reads = this.#instruments.metric.histogram("destack.client.query.duration", {
            unit: "s",
            attributes: {},
        });
        this.#searchThrottle = new Throttle(options.environment.clock, REMOTE_SEARCH_PAUSE);
        this.$party = Outbox.origin(options.caller);
        this.$undoStack = new UndoStack(this);
        this.#undoStacks = base === undefined ? new Set<UndoStack>() : base.#undoStacks;
        this.#undoStacks.add(this.$undoStack);

        // replicate the scope's objects for the caller, and the principals storing local objects
        this.#relations =
            base === undefined || base.#options.objects !== options.objects
                ? DeviceReplica.#related(Object.values(options.objects))
                : base.#relations;
        this.$objects = new Observable(this.#relations.objects);
        this.$scope = options.scope;
        this.$caller = options.caller;
        this.#owners = [options.caller, ...(options.device === undefined ? [] : [options.device])];

        // follow the live queries of replicated types, predicting the party's calls in the node's store
        this.#remote = options.remote;
        this.#connections = base === undefined ? new ObjectConnectionSet() : base.#connections;
        this.#connections.add(this.#remote.connection, this.#closing.signal);
        this.#isLocalFollowed = options.local === "followed";
        this.$branch = options.branch;
        this.$store = base?.$store ?? this.#openStore(options);
        this.#outbox = present(this.$store.outbox, "the client's outbox");
        const stopReplays = this.$store.listenRefusals((error, scope) => {
            if (scope === this.$scope && Replay.failure(error) !== undefined) {
                this.#refusal = this.#refusal.refuse(error);
            }
        });

        // fail the open follows of replicated types once the remote refuses the connection for good
        const stopConnection = this.#connections.connection.listen((state) => {
            const refusal = ObjectConnectionState.refusal(state);
            if (refusal !== undefined) {
                this.#connectionRefusal = this.#connectionRefusal.refuse(refusal);
            }
        });

        // write the caller and retry failed follows whenever the remote comes online
        const stopCallerWrites = this.#remote.connection.listen((state) => {
            if (state.status === "online") {
                this.$store.sink.resume(this.$scope).catch((error: unknown) => {
                    if (!Failure.isAbort(error)) {
                        globalThis.reportError(error);
                    }
                });
                const written = this.#callerWrite.then(async () => {
                    // leave an outage to the next connection
                    const caller = await this.#askCaller();
                    if (caller !== undefined) {
                        await this.#writeCaller(caller);
                    }
                });
                this.#callerWrite = written.catch((error: unknown) => {
                    // skip the connection's refusal
                    const isRefusal = ObjectConnectionState.isRefusal(
                        this.#remote.connection.value,
                        error,
                    );
                    if (!Failure.isAbort(error) && !isRefusal) {
                        globalThis.reportError(error);
                    }
                });
            }
        });
        this.#stopListening = () => {
            stopReplays();
            stopConnection();
            stopCallerWrites();
        };

        // publish the store's sync at each change of its connection and outbox
        this.$sync = base?.$sync ?? new Observable(this.#readSync());
        if (base === undefined) {
            const publish = () => this.$sync.set(this.#readSync());
            this.#connections.connection.listen(publish);
            this.$store.sink.failing.listen(publish);
            this.#outbox.waiting.listen(publish);
            this.#outbox.refusals.listen(publish);
            this.#outbox.failing.listen(publish);
        }

        // read over the local replica and call the client's methods, for collections and tabs
        this.#queries = new QueryCache(options.environment.clock, QUERY_TTL);
        this.$source = {
            connection: ObjectSync.connection(this.$sync, options.scope, this.#closing.signal),
            rows: (object, query) =>
                this.#queries.subscribe(QueryCache.key("rows", object, query), () => {
                    const followed = this.#followRows(object, query);

                    return ObjectQuery.nest(
                        followed,
                        followed.compile,
                        query,
                        () => this.$objects.value,
                    );
                }),
            results: (object, query) =>
                this.#queries.subscribe(QueryCache.key("results", object, query), () =>
                    this.#followGroups(object, query),
                ),
            find: (object, query) => this.#once(() => this.#find(object, query)),
            get: (object, query, references) =>
                this.#once(() => this.#get(object, query, references)),
            measure: (object, query) => this.#once(() => this.#measure(object, query)),
            call: (object, name, input) => this.$call(object, name, input),
            ask: (object, name, input) => this.$ask(object, name, input),
            upload: ObjectSource.refuseUpload("a device's replica"),
            clock: options.environment.clock,
            permissions: (_object, target) => this.$permissions(target),
        };

        // read the store's replicas of the scope: durable, ephemeral and external objects
        this.$replica = this.#replicate();
        this.#ephemeral = this.#replicateSeparately(EPHEMERAL_PUBLICATION);
        this.#external = this.#replicateSeparately(EXTERNAL_PUBLICATION);
        this.#routes = this.#route(this.#relations.objects);

        // read the caller's access rows the store follows, and decide its checks over the replicas
        this.$access = this.$store.accessReplica(options.scope);

        // read every replica and the local objects through one local feed
        this.#local = new dataflow.Feed(
            options.database,
            [...this.$objects.value.map((object) => object.table), sync.replicaResult],
            {
                upstream: this.#upstream(),
            },
        );

        // give each object type its collection by key
        const collections = ObjectCollection.each(this.$source, options.objects, () =>
            this.$context(),
        );
        ObjectCollection.define(this, collections);
    }

    /** Open the store of a base client's database, settling undo entries as the server answers. */
    #openStore(options: ObjectClientOptions<Objects>): ObjectStore {
        const { branch, storage, refresh, publisher } = options;

        return new ObjectStore({
            servers: this.#servers(),
            principal: options.caller,
            blobs: new BlobStore({
                storage: new MemoryBlobStorage(options.environment.crypto),
                database: options.database,
                environment: options.environment,
            }),
            origin: { package: nth(this.$objects.value, 0).package },
            chain: async () => undefined,
            remote: options.remote,
            ...(publisher === undefined
                ? {}
                : {
                      publisher: (home: string) => {
                          // follow the connection of each home's remote the store opens
                          const remote = publisher(home);
                          this.#connections.add(remote.connection, this.#closing.signal);

                          return remote;
                      },
                  }),
            ...(options.device === undefined ? {} : { device: options.device }),
            ...(storage === undefined ? {} : { storage }),
            ...(refresh === undefined ? {} : { refresh }),
            upgrade: (packages, remote, scope) => this.#upgrade(packages, remote, scope),
            log: { retention: options.log?.retention ?? LOCAL_LOG_RETENTION },
            outbox: {
                ...(branch === undefined ? {} : { branch }),
                ...(options.push === undefined ? {} : { mutations: options.push.mutations }),
                ...(options.retry === undefined ? {} : { retry: options.retry }),
                ...(options.closed === undefined ? {} : { closed: options.closed }),
                executed: async (_database, id, value) => {
                    for (const stack of this.#undoStacks) {
                        stack.settle(id, value);
                    }
                },
                rejected: async (_transaction, ids) => {
                    for (const stack of this.#undoStacks) {
                        stack.forget(ids);
                    }
                },
            },
            environment: options.environment,
        });
    }

    /** Serve each package's local object types, the first following the replicated types. */
    #servers(): PackageSource[] {
        // group the served local types by their package, the first following the replicated ones
        const objects = RelationGraph.withExtensions(this.#types);
        const followed = objects.filter((object) => this.#isFollowed(object));
        const local = Map.groupBy(
            objects.filter((object) => !this.#isFollowed(object)),
            (object) => object.package.id,
        );
        const owner = nth(objects, 0).package;
        const packages = new Map([
            [owner.id, owner],
            ...objects.map((each) => [each.package.id, each.package] as const),
        ]);

        return [...new Set([owner.id, ...local.keys()])].map((id) => {
            // serve each package's local types
            const served = local.get(id) ?? [];
            const handle = Package.of(present(packages.get(id), `package ${id}`), {
                objects: served,
            });
            const follows = id === owner.id ? followed : [];

            return {
                kind: "local",
                implementation: defineServer(handle, { follows }),
            };
        });
    }

    /** Report whether the client follows a type's live queries from its node. */
    #isFollowed(object: ObjectType): boolean {
        return object.storage !== "local" || this.#isLocalFollowed;
    }

    /** List the tables of the client's objects a publication replicates to it. */
    #tables(publication: ObjectPublication): Table[] {
        return this.$objects.value
            .filter((object) => this.#origin(object) === publication)
            .map((object) => object.table);
    }

    /** Read where a type's rows come from: the device for local objects, else their publication. */
    #origin(object: ObjectType): ObjectPublication | typeof LOCAL_ORIGIN {
        return object.storage === "local" ? LOCAL_ORIGIN : object.publication;
    }

    /** Measure each query through the replica with its root, by the client's routes now. */
    #upstream(): dataflow.Upstream {
        // read a root's publication's replica, refusing one without
        const readSource = (node: sync.Node) => {
            // take the root's origin and its publication's replica
            const { origins, upstreams } = this.#routes;
            const origin = origins.get(DeviceReplica.#rootOf(node).table);
            const upstream =
                origin === undefined || origin === LOCAL_ORIGIN ? undefined : upstreams.get(origin);
            if (upstream === undefined) {
                throw new TypeError(
                    `no '${origin}' replica for table '${DeviceReplica.#rootOf(node).table[TABLE].sqlName}'`,
                );
            }

            return upstream;
        };
        const routes = () => this.#routes;

        return {
            get watches() {
                return [...routes().upstreams.values()].flatMap((upstream) => upstream.watches);
            },
            groups: (node) => readSource(node).groups(node),
            group: (change) =>
                [...this.#routes.upstreams.values()]
                    .map((upstream) => upstream.group(change))
                    .find((group) => group !== undefined),
            isMeasured: (node) => {
                // measure here every node of local objects, and at the source only nodes within the root's origin
                const { origins } = this.#routes;
                const root = DeviceReplica.#rootOf(node);
                const origin = origins.get(root.table);
                if (origin === LOCAL_ORIGIN) {
                    return false;
                }

                // measure here a read the source does not name, but its relations at the source
                if (node.kind !== "relation" && DeviceReplica.#isLocalRead(root.name)) {
                    return false;
                }
                for (let at: sync.Node | undefined = node; at !== undefined; at = at.parent) {
                    if (origins.get(at.table) !== origin) {
                        return false;
                    }
                }

                return true;
            },
        };
    }

    /** Read where each type's rows come from, and the replica of each publication. */
    #route(objects: readonly ObjectType[]): Routes {
        // map tables to origins
        const origins = new Map(
            objects.map((object) => [object.table, this.#origin(object)] as const),
        );

        // map publications to their replicas
        const separate = [
            [EPHEMERAL_PUBLICATION, this.#ephemeral],
            [EXTERNAL_PUBLICATION, this.#external],
        ] as const;
        const upstreams = new Map<ObjectPublication, dataflow.Upstream>([
            [DURABLE_PUBLICATION, this.$replica.upstream(this.$database, this.$prediction)],
            ...separate.flatMap(([publication, replica]) =>
                replica === undefined
                    ? []
                    : [[publication, replica.upstream(this.$database, undefined)] as const],
            ),
        ]);

        return { origins, upstreams };
    }

    /** Replicate the tables of the client's durable objects. */
    #replicate(): dataflow.Replica {
        return new dataflow.Replica({
            name: Shape.replicaName(DURABLE_PUBLICATION),
            scope: this.$scope,
            tables: this.#tables(DURABLE_PUBLICATION),
        });
    }

    /** Replicate a publication's tables in a separate replica, absent for no tables. */
    #replicateSeparately(publication: ObjectPublication): dataflow.Replica | undefined {
        const tables = this.#tables(publication);

        return tables.length === 0
            ? undefined
            : new dataflow.Replica({ name: publication, scope: this.$scope, tables });
    }

    /** Replicate one scope's objects, migrating its database's tables once. */
    static async open<const Objects extends Readonly<Record<string, ObjectType>>>(
        options: ObjectClientOptions<Objects>,
    ): Promise<DeviceClient<Objects>> {
        // read which tables the database's opener created as replicas
        await options.database.declareApplied(DeviceReplica.tables(options.objects));

        // declare the stored types, then migrate the database once
        const own = Object.values(options.objects);
        const instruments = TelemetryScope.of(
            import.meta.destack.package,
            options.environment.telemetry,
        );
        const catalog = await DeviceCatalog.open(
            options.database,
            [...own, ...(options.known ?? [])],
            instruments,
        );
        const { types: stored, live } = await catalog.list(own);
        const scope = (await options.database.log.scopeMaybe()) ?? options.scope;
        await DeviceReplica.#create(
            options.database,
            [...own, ...stored],
            scope,
            options.tables,
            options.beforeApply,
        );

        // open the store with them, and declare the scope's live types
        const client = new DeviceReplica(options, catalog, stored, live);
        const declared = client.#declare(live.get(options.scope) ?? [], []);
        await client.#migrate(declared, client.$database);
        await client.#apply(declared);

        // follow what a closed client left for a time, and its scope's access rows when it replicates any
        await client.#followLeft();
        await client.#followAccess();

        return DeviceReplica.#collected(client);
    }

    /** Open the client of another scope over this client's database, store and outbox. */
    async $at(scope: string): Promise<DeviceClient<Objects>> {
        // derive the scope's options, its remote toward the scope's home
        const options = this.#options;
        const remote = options.publisher?.(scope) ?? options.remote;
        const client = new DeviceReplica(
            { ...options, scope, remote },
            this.#catalog,
            [],
            this.#live,
            this.#base ?? this,
        );

        // declare the scope's live types from open, or its stored rows once written afterwards
        await client.#migrateNext(async () => {
            // read the scope's stored types, migrating and applying any the client lacks
            const stored = this.#live.get(scope) ?? (await this.#catalog.stored(scope));
            const declared = client.#declare(stored, []);
            await (client.#base ?? client).#migrate(declared, client.$database);
            await client.#apply(declared);
        });

        // follow the scope's access rows when it replicates any
        await client.#followAccess();

        return DeviceReplica.#collected(client);
    }

    /** The relations between the client's object types. */
    get $relations(): RelationGraph {
        return this.#relations;
    }

    /** Find one of the replica's types by its reference, refusing one it lacks. */
    $type(reference: sync.ObjectTypeReference): ObjectType {
        return present(
            this.$objects.value.find((each) => each.isTypeOf(reference)),
            `the type ${reference.type} of scope '${this.$scope}'`,
        );
    }

    /** Read the client's own copy of a type at its release, the given one where it lacks that. */
    #declared(object: ObjectType): ObjectType {
        const { version } = object.package;

        return (
            this.$objects.value.find(
                (each) => each.same(object) && each.package.version === version,
            ) ?? object
        );
    }

    /** Replicate more object types in the client's scope, as the scope's home describes them. */
    $declare(types: readonly sync.ObjectTypeReference[]): Promise<void> {
        // return early once every requested type is known
        const bare = types.map((type) => sync.ObjectTypeReference.of(type));
        if (this.#lacking(bare).length === 0) {
            return Promise.resolve();
        }

        // request the bare types at once, without those of earlier declarations
        const earlier = [...this.#requests];
        const missing = this.#missing(bare)
            .map((reference) => sync.ObjectTypeReference.key(reference))
            .filter((key) => !this.#requests.has(key));
        const description = this.#describe(bare, earlier);
        description.catch(() => undefined);
        for (const key of missing) {
            this.#requests.add(key);
        }

        // declare them after the last declaration
        const declaration = this.#declaration
            .then(async () => {
                // request them again without an earlier declaration that failed
                const { objects } = this.#catalog.pool;
                const isComplete = earlier.every((key) => objects.has(key));
                const described = await (isComplete ? description : this.#describe(bare));

                // migrate the store to them, then refuse the types the home lacks
                const keys = new Set(described.map((each) => ObjectDescription.key(each)));
                const lacking = this.#missing(bare).filter(
                    (reference) => !keys.has(sync.ObjectTypeReference.key(reference)),
                );
                const known = bare.filter((reference) => !lacking.includes(reference));
                await this.#migrateNext(async () => {
                    const declared = this.#declare(known, described);
                    await (this.#base ?? this).#store(new Map([[this, declared]]), this.#catalog);
                    await this.#apply(declared);
                });
                const [unknown] = lacking;
                if (unknown !== undefined) {
                    throw ObjectError.of(
                        "TYPE_NOT_FOUND",
                        `object type ${unknown.type} of '${unknown.packageId}' not found`,
                    );
                }
            })
            .finally(() => {
                for (const key of missing) {
                    this.#requests.delete(key);
                }
            });
        this.#declaration = declaration.catch(() => undefined);

        return declaration;
    }

    /** Migrate the store after its last migration. */
    #migrateNext(migrate: () => Promise<void>): Promise<void> {
        // queue the migration on the store's client
        const base = this.#base ?? this;
        const migration = base.#migration.then(migrate);
        base.#migration = migration.catch(() => undefined);

        return migration;
    }

    /** Key the types the client knows. */
    #known(): ReadonlySet<string> {
        return new Set(
            this.$objects.value.map((object) => sync.ObjectTypeReference.key(object.typeReference)),
        );
    }

    /** List the given types the client lacks. */
    #lacking(types: readonly sync.ObjectTypeReference[]): sync.ObjectTypeReference[] {
        const known = this.#known();

        return types.filter((reference) => !known.has(sync.ObjectTypeReference.key(reference)));
    }

    /** List the given types the client and its pool lack. */
    #missing(types: readonly sync.ObjectTypeReference[]): sync.ObjectTypeReference[] {
        const known = this.#known();
        const { objects } = this.#catalog.pool;

        return types.filter((reference) => {
            const key = sync.ObjectTypeReference.key(reference);

            return !known.has(key) && !objects.has(key);
        });
    }

    /** Describe the given types the client lacks at the scope's home, without requested ones. */
    async #describe(
        types: readonly sync.ObjectTypeReference[],
        requested: readonly string[] = [],
    ): Promise<ObjectDescription[]> {
        // select the types neither the client nor an earlier request has
        const missing = this.#missing(types).filter(
            (reference) => !requested.includes(sync.ObjectTypeReference.key(reference)),
        );
        if (missing.length === 0) {
            return [];
        }

        // request them without the known ones that lack no reference
        const known = this.#catalog.complete([...this.#known()]);
        const request = { types: missing, known: [...known, ...requested] };

        return await this.#remote.types(this.$scope, request, this.#closing.signal);
    }

    /** Declare the types the client lacks with the described ones and those they roll up. */
    #declare(
        types: readonly sync.ObjectTypeReference[],
        described: readonly ObjectDescription[],
    ): ObjectType[] {
        // take the types the client lacks
        const known = this.#known();
        const lacking = this.#lacking(types);
        if (lacking.length === 0) {
            return [];
        }

        // declare the described types the pool lacks
        const { pool } = this.#catalog;
        this.#catalog.declare(
            described.filter((each) => !pool.objects.has(ObjectDescription.key(each))),
        );

        // list the requested and described types
        const keys = new Set([
            ...lacking.map((reference) => sync.ObjectTypeReference.key(reference)),
            ...described.map((each) => ObjectDescription.key(each)),
        ]);
        const declared = [...keys]
            .filter((key) => !known.has(key))
            .map((key) => present(pool.objects.get(key), `the type ${key}`));

        // log the declaration
        this.#instruments.log.debug("destack.client.declared", {
            "destack.scope.id": this.$scope,
            "destack.object.types": lacking.map((reference) =>
                sync.ObjectTypeReference.key(reference),
            ),
            "destack.object.described": described.map((each) => ObjectDescription.key(each)),
            "destack.object.served": declared.map((type) =>
                sync.ObjectTypeReference.key(type.typeReference),
            ),
        });

        return this.#withReferences(declared);
    }

    /** List some types with those they refer to or count that the client lacks. */
    #withReferences(types: readonly ObjectType[], catalog = this.#catalog): ObjectType[] {
        const known = this.$objects.value;

        return catalog
            .withReferences(types)
            .filter((type) => types.includes(type) || !known.some((each) => each.same(type)));
    }

    /** List the store's types with declared ones in place of theirs, each once. */
    #typesWith(declared: readonly ObjectType[]): readonly ObjectType[] {
        const added = ObjectType.distinct(declared).filter((type) => !this.#types.includes(type));
        const others = this.#types.filter((type) => !added.some((object) => object.same(type)));

        return added.length === 0 ? this.#types : [...others, ...added];
    }

    /** Create the tables of declared types that the store lacks. */
    async #migrate(declared: readonly ObjectType[], database: DatabaseConnection): Promise<void> {
        const types = this.#typesWith(declared);
        if (types !== this.#types) {
            await DeviceReplica.#create(database, types);
        }
    }

    /** Store the types each client declared and create their tables, all or none. */
    async #store(
        declared: ReadonlyMap<DeviceReplica, readonly ObjectType[]>,
        catalog: DeviceCatalog,
        database: DatabaseConnection = this.$database,
    ): Promise<void> {
        // write nothing for clients that lack none
        const added = [...declared.values()].flat();
        if (added.length === 0) {
            return;
        }

        // store the types with their tables, clearing each written scope from the open-time live map
        await database.transaction(async (transaction) => {
            for (const [client, types] of declared) {
                await catalog.store(transaction, client.$scope, types);
            }
            await this.#migrate(added, transaction);
        });
        for (const [client, types] of declared) {
            if (types.length > 0) {
                this.#live.delete(client.$scope);
            }
        }
    }

    /** Serve types in the client's store, whose tables it has. */
    #serve(types: readonly ObjectType[]): void {
        // return early while the store serves them
        if (types === this.#types) {
            return;
        }
        this.#types = types;

        // serve them with their extensions, as the store opened
        this.$store.apply(this.#servers(), []);

        // push the changes of the types
        this.#outbox.prediction.wake();
    }

    /** Serve declared types, replacing the client's types of the same reference. */
    async #apply(declared: readonly ObjectType[]): Promise<void> {
        // skip a client that lacks none
        if (declared.length === 0) {
            return;
        }

        // serve them in the store, which every scope's client shares
        const base = this.#base ?? this;
        base.#serve(base.#typesWith(declared));

        // relate, replicate and feed the declared types beside the client's own
        const known = this.$objects.value;
        const kept = known.filter((type) => !declared.some((each) => each.same(type)));
        this.#relations = DeviceReplica.#related([...kept, ...declared]);
        this.$replica = this.#replicate();
        this.#ephemeral = this.#replicateSeparately(EPHEMERAL_PUBLICATION);
        this.#external = this.#replicateSeparately(EXTERNAL_PUBLICATION);
        this.#routes = this.#route(this.#relations.objects);
        this.#local.declare(declared.map((object) => object.table));

        // tell the client's readers, and title the refusals of the types served now
        this.$objects.set(this.#relations.objects);
        this.$sync.set(base.#readSync());

        // follow the open queries again once later types replaced some
        if (kept.length < known.length) {
            const open = [...this.#subscriptions];
            this.#subscriptions.clear();
            await Promise.all(open.map((each) => each.refollow()));
        }
        await this.#followAccess();
    }

    /** Settles once the store finished the migrations queued so far. */
    get $migrated(): Promise<void> {
        return (this.#base ?? this).#migration;
    }

    /** The packages of the store's types. */
    get $packages(): PackageVersion[] {
        return ObjectType.packages((this.#base ?? this).#types);
    }

    /** Upgrade to a home's later packages, and add the types that stored ones read and lack. */
    async #upgrade(
        packages: readonly PackageVersion[],
        remote: ObjectRemote,
        scope: string,
    ): Promise<void> {
        // list the home's types among the store's, as it lacks the local ones
        const homed = this.#types.filter(
            (type) => type.storage !== "local" && type.compare(packages) !== undefined,
        );

        // read the descriptions of the later and the incomplete ones
        const incomplete = this.#catalog.incomplete(homed);
        const types = homed
            .filter((type) => type.compare(packages) === "earlier" || incomplete.includes(type))
            .map((type) => type.typeReference);
        if (types.length > 0) {
            await this.$upgrade(await remote.types(scope, { types }, this.#closing.signal));
        }
    }

    /** List described types the store lacks, and later editions of one package if given. */
    #outdated(described: readonly ObjectDescription[], packageId?: PackageId): ObjectDescription[] {
        return described.filter((each) => {
            const known = this.#types.find((type) =>
                type.isTypeOf(ObjectDescription.reference(each)),
            );

            return known === undefined
                ? !this.#catalog.pool.objects.has(ObjectDescription.key(each))
                : (packageId === undefined || packageId === each.package.id) &&
                      known.compare([each.package]) === "earlier";
        });
    }

    /** Add described types the store lacks, and replace earlier ones, of one package if given. */
    async $upgrade(described: readonly ObjectDescription[], packageId?: PackageId): Promise<void> {
        // skip an upgrade when every described type is known in the same or a later edition
        const base = this.#base ?? this;
        if (described.length === 0 || base.#outdated(described, packageId).length === 0) {
            return;
        }
        await this.#migrateNext(async () => {
            // select the types the store lacks, and the later ones of the package
            const later = base.#outdated(described, packageId);
            if (later.length === 0) {
                return;
            }
            const catalog = base.#catalog.copy();
            const upgraded = catalog.declare(later);

            // group them by the scopes that have them or a type that reads them, with what they read
            const declared = new Map(
                [...base.#clients].map((client) => {
                    const known = catalog.withRead(client.$objects.value);
                    const own = upgraded.filter((type) => known.some((each) => each.same(type)));

                    return [client, client.#withReferences(own, catalog)] as const;
                }),
            );

            // change the tables below the queued changes, and predict those over the later types
            const change = async (transaction: DatabaseConnection) => {
                await base.#store(declared, catalog, transaction);
                base.#serve(base.#typesWith([...declared.values()].flat()));
            };
            const served = base.#types;
            try {
                await base.$database.transaction(
                    async (transaction) =>
                        await base.$prediction.rebase(transaction, () => change(transaction), {
                            reason: "release",
                        }),
                    { constraints: "deferred" },
                );
            } catch (error) {
                // serve the earlier types again, whose tables the database still has
                base.#serve(served);
                throw error;
            }
            base.#catalog.add(upgraded);

            // tell each scope's readers
            for (const [client, types] of declared) {
                await client.#apply(types);
            }
            await base.$store.dropFollowers();
        });
    }

    /** Read a client as holding a collection per object type, which its constructor defined. */
    static #collected<Objects extends Readonly<Record<string, ObjectType>>>(
        client: DeviceReplica<Objects>,
    ): DeviceClient<Objects> {
        // oxlint-disable-next-line typescript/consistent-type-assertions, typescript/no-unsafe-type-assertion -- the constructor defines each key's collection
        return client as DeviceClient<Objects>;
    }

    /** Follow the scope's access rows once when the client replicates any objects. */
    async #followAccess(): Promise<void> {
        if (
            this.#accessFollower === undefined &&
            this.$objects.value.some((type) => type.storage !== "local")
        ) {
            await this.$store.follow(ACCESS_FOLLOWER, [{ scope: this.$scope, queries: [] }]);
            this.#accessFollower = ACCESS_FOLLOWER;
        }
    }

    /** Move what earlier clients left open onto one follower for a time to live. */
    async #followLeft(): Promise<void> {
        await this.$store.retireFollowers(CLIENT_FOLLOWER, LEFT_FOLLOWER, QUERY_TTL);
    }

    /** Open a client over a database and a lent connection until the stack closes. */
    static async start<const Objects extends Readonly<Record<string, ObjectType>>>(
        options: ObjectClientOptions<Objects> & { readonly remote: ObjectConnection },
        stack: AsyncDisposableStack,
    ): Promise<DeviceClient<Objects>> {
        // open the client, closed with the stack
        const client = await DeviceReplica.open(options);
        stack.defer(() => client.$close());

        // push and follow until then, capturing a failure that ends the loops
        const stopping = new AbortController();
        const running = client.$run(stopping.signal).catch((error: unknown) => {
            if (error !== stopping.signal.reason) {
                client.#instruments.captureException(error, { isEscaped: true });
            }
        });
        stack.defer(async () => {
            stopping.abort();
            await running;
        });

        return client;
    }

    /** What the replicas show over their homes' rows: queued mutations and the branch. */
    get $prediction(): dataflow.Prediction {
        return this.#outbox.prediction;
    }

    /** The steps of the requests each queued undo reverses, which the outbox replays. */
    get $undos(): Outbox["undos"] {
        return this.#outbox.undos;
    }

    /** The writer of the client's ephemeral objects: its store's. */
    get $writerId(): string {
        return this.$store.writerId;
    }

    /** The clock the client reads time at, its environment's. */
    get $clock(): Clock {
        return this.$environment.clock;
    }

    /** List the tables a client's local database has for some object types. */
    static tables(objects: Readonly<Record<string, ObjectType>>): Table[] {
        return [
            ...new Set([
                ...STORE_TABLES,
                ...decisionTables,
                ...RelationGraph.withExtensions(Object.values(objects)).map(
                    (object) => object.table,
                ),
                ...sync.replicaTables,
                ...sync.predictionTables,
                otlpExport,
                typeDeclaration,
            ]),
        ];
    }

    /** Create or migrate a client's local tables in a scope. */
    static async migrate(
        database: DatabaseConnection,
        scope: string,
        objects: Readonly<Record<string, ObjectType>>,
        tables: readonly Table[] = [],
        beforeApply?: MigrateOptions["beforeApply"],
    ): Promise<void> {
        // split replicated and local tables, deduplicating plain tables by SQL name
        const { replicated, reloaded, local } = DeviceReplica.#divide(objects);
        const localTables = new Map(
            [...local, ...tables].map((table) => [table[TABLE].sqlName, table] as const),
        );

        // migrate the replicated tables beside the local ones
        await database.migrate(replicated, {
            scope,
            isReplica: true,
            isRetaining: true,
            replicated: new Set(replicated.map((table) => table[TABLE].sqlName)),
            reloaded: new Set(reloaded.map((table) => table[TABLE].sqlName)),
            local: [...localTables.values()],
            ...(beforeApply === undefined ? {} : { beforeApply }),
        });
    }

    /** Create or migrate the tables of a device's types in a scope, or its log's scope. */
    static async #create(
        database: DatabaseConnection,
        types: readonly ObjectType[],
        scope?: string,
        tables: readonly Table[] = [],
        beforeApply?: MigrateOptions["beforeApply"],
    ): Promise<void> {
        const objects = Object.fromEntries(
            types.map(
                (object) => [sync.ObjectTypeReference.key(object.typeReference), object] as const,
            ),
        );
        await DeviceReplica.migrate(
            database,
            scope ?? (await database.log.scope()),
            objects,
            tables,
            beforeApply,
        );
    }

    /** List the tables of a client's local database with an unapplied declaration, by name. */
    static async unapplied(
        database: DatabaseConnection,
        objects: Readonly<Record<string, ObjectType>>,
    ): Promise<string[]> {
        const { replicated, local } = DeviceReplica.#divide(objects);

        return [
            ...(await database.unapplied(replicated, {
                isReplica: true,
                replicated: new Set(replicated.map((table) => table[TABLE].sqlName)),
            })),
            ...(await database.unapplied(local)),
        ];
    }

    /** Relate a client's types, refusing a rollup over a relation they lack. */
    static #related(objects: readonly ObjectType[]): RelationGraph {
        // relate the types, refusing a rollup over a type the client lacks, such as a package's other types
        const graph = new RelationGraph(objects);
        const missing = graph.missingRollup();
        if (missing !== undefined) {
            throw new TypeError(
                `rollup '${missing.rollup}' of '${missing.object.name}' is invalid: the client's types lack its relation '${missing.relation}'`,
            );
        }

        return graph;
    }

    /** Split a client's tables into replicated and local ones, with those homes send again. */
    static #divide(objects: Readonly<Record<string, ObjectType>>): {
        readonly replicated: Table[];
        readonly reloaded: Table[];
        readonly local: Table[];
    } {
        // keep access, scope and replicated object tables replicated, leaving device tables local
        const graph = RelationGraph.withExtensions(Object.values(objects));
        const replicated = [
            ...new Set([
                ...accessTables,
                ...decisionTables,
                ...graph
                    .filter((object) => object.storage !== "local")
                    .map((object) => object.table),
            ]),
        ];
        const local = DeviceReplica.tables(objects).filter((table) => !replicated.includes(table));

        // list the tables whose every row comes from a home
        const access = new Set([...accessTables, ...decisionTables]);
        const reloaded = graph
            .filter(({ storage }) => storage !== "local" && storage !== "ephemeral")
            .map((object) => object.table)
            .filter((table) => !access.has(table));

        return { replicated, reloaded, local };
    }

    /** Call an object type's mutating method by name as one mutation, as recorded calls do. */
    $call(
        called: ObjectType,
        name: string,
        input: JsonObject,
        options: MutationOptions = this.#identify(),
        version = called.version(name),
    ): Submission<unknown> {
        // take the client's own copy of the type, which has its handler
        const object = this.#declared(called);

        // refuse a local object's method without its code, as no server runs it
        if (object.storage === "local" && !object.method(name).isPredicted) {
            throw new TypeError(`method '${object.name}.${name}' of a local object has no handler`);
        }

        // send an ephemeral call at once, and write a local one at once in the client's database
        if (object.storage === "ephemeral" || object.storage === "local") {
            const done = this.#recordCall(object, name, input, version).then((call) =>
                object.storage === "ephemeral" || this.#isLocalFollowed
                    ? this.#send(call, this.#readScope(object), options.actor)
                    : this.#write(object, name, call),
            );

            return new Submission(done, done);
        }

        // queue the prediction, on the main line for a branch's methods
        const queued = this.#queue(
            (context) => context.call(object, name, input, version),
            this.#isBranchType(object),
            options,
        );
        const predicted = queued.then((entry) => entry.result.value);
        const answered = queued.then(async (entry) => {
            // answer its prediction once settled where it composed into the latest mutation
            if (entry.result.isComposed) {
                await this.$outcome(entry.id);

                return entry.result.value;
            }

            // else the home's result of the mutation's one call
            const { results = await this.#outbox.results(entry.id) } = entry.result;
            const [result] = results;

            return result;
        });

        return new Submission(predicted, answered);
    }

    /** Run an action's call on resolved inputs as one mutation, predicted and undone as one. */
    $perform<Inputs extends ActionInputs>(
        action: Action<Inputs>,
        values: ActionArguments<Inputs>,
    ): Submission<readonly unknown[]> {
        // run a branch type's calls on the main line
        const call = present(action.call, `the call of action '${action.name}'`);

        return ObjectReplica.perform(this, action, values, (run) =>
            this.#mutation(run, this.#isBranchType(call.object), this.#identify()),
        );
    }

    /** Read what actions read here: who the client is for, its scope and the time. */
    $context(): ActionContext {
        return ObjectReplica.context(this);
    }

    /** Open one text field of an object for editing. */
    $text(object: ObjectType, id: string, field: string): TextDocument {
        return new TextDocument(this, object, id, field);
    }

    /** Predict several calls together and queue them as one mutation. */
    $mutation<Value>(
        run: (mutation: MutationContext) => Promise<Value>,
        options: MutationOptions = this.#identify(),
    ): Submission<Value> {
        return this.#mutation(run, false, options);
    }

    /** Predict several calls together, on the main line when asked, as one mutation. */
    #mutation<Value>(
        run: (mutation: MutationContext) => Promise<Value>,
        isMainLine: boolean,
        options: MutationOptions,
    ): Submission<Value> {
        // answer the run's result once the home settles the mutation
        const queued = this.#queue(run, isMainLine, options);
        const predicted = queued.then((entry) => entry.result.value);
        const answered = queued.then(async (entry) => {
            if (entry.result.results === undefined) {
                await this.$outcome(entry.id);
            }

            return entry.result.value;
        });

        return new Submission(predicted, answered);
    }

    /** Predict calls and queue them as one mutation or into the latest, or send elevated ones. */
    #queue<Value>(
        run: (mutation: MutationContext) => Promise<Value>,
        isMainLine: boolean,
        options: MutationOptions,
    ): Promise<{ readonly id: string; readonly result: Queued<Value> }> {
        // predict every call as a new mutation or composed into the latest one
        const { id, actor } = options;
        let elevated: { readonly calls: readonly sync.Call[]; readonly value: Value } | undefined;
        const predicted = this.$prediction.predict<Queued<Value>>(
            this.$database,
            id,
            this.$party,
            async (database, latest) => {
                // collect calls, steps and predicted row changes
                const calls: sync.Call[] = [];
                const steps: StoredStep[] = [];
                const changes: RowChange[] = [];
                const checkedOut = isMainLine
                    ? undefined
                    : await this.$prediction.checkedOut(database);

                // predict each call under the mutation's request
                let position = 0;
                const invoke = async (
                    called: ObjectType,
                    name: string,
                    input: JsonObject,
                    version = called.version(name),
                ) => {
                    // take the client's own copy of the type, which has its handler
                    const object = this.#declared(called);

                    // reject ephemeral and local objects, and branch calls on a branch
                    if (object.storage === "ephemeral" || object.storage === "local") {
                        throw new TypeError(
                            `${object.storage} object ${object.name} cannot be written in a batch`,
                        );
                    } else if (checkedOut !== undefined && this.#isBranchType(object)) {
                        throw new TypeError(
                            `${object.name} is a branch type: write it through mutate on the main line`,
                        );
                    }

                    // record the call in the scope it acts in, refusing a second home
                    const { scope, target } = await this.#actingScope(
                        database,
                        object,
                        name,
                        input,
                    );
                    const entry = await this.#recordCall(object, name, input, version, scope);
                    this.#requireOneHome(calls, entry);
                    calls.push(entry);

                    // predict it on its input converted to the client's edition
                    const stepped = await this.$step(
                        database,
                        object,
                        name,
                        object.upgrade(name, entry),
                        { id, position },
                        false,
                        target,
                    );
                    position = stepped.position;
                    steps.push(stepped.step, ...stepped.nested);
                    changes.push(...stepped.changes);

                    return stepped.result;
                };
                const result = await run({
                    collection: (object) =>
                        mapValues<Readonly<Record<string, Method>>, Writer<typeof object>>(
                            this.#routed(object, true),
                            (_method, name) => (input: JsonObject) => invoke(object, name, input),
                        ),
                    call: invoke,
                });

                // drop the prediction of elevated calls, which no queue sends later
                if (calls.some((call) => this.$store.isElevated(call))) {
                    elevated = { calls, value: result };
                    throw new DOMException("the home runs the mutation at once", "AbortError");
                }

                // remember for undo, composing predicted calls into the latest mutation of their release
                const isComposable = calls.every(
                    (call, index) =>
                        this.$method(call).method.isPredicted &&
                        call.release === latest?.calls[index]?.release,
                );
                const composable = isComposable ? latest?.id : undefined;
                const composed = this.$undoStack.remember(id, steps, composable, actor);

                // queue the calls, or replace the latest mutation's with the composed ones
                if (composed === undefined || latest === undefined) {
                    return {
                        kind: "add",
                        calls,
                        result: { value: result, isComposed: false },
                        changes,
                    };
                }
                const replaced = latest.calls.map((call, index) => ({
                    ...call,
                    input: nth(composed, index).input,
                    edition: this.$method(call).object.inputEdition(call.method),
                }));

                return {
                    kind: "compose",
                    calls: replaced,
                    result: { value: result, isComposed: true },
                    changes,
                };
            },
            { isMainLine, actor },
        );

        // send elevated calls to their home at once
        const added = predicted.catch(async (error: unknown) => {
            if (elevated === undefined) {
                throw error;
            }
            const { calls, value } = elevated;
            const results = await this.$sendElevated(calls, options);

            return { id, result: { value, isComposed: false, results } };
        });

        // order the undo stack's reads after the prediction, and tell its listeners
        this.$undoStack.queue(id, added);

        return added;
    }

    /** Predict recorded calls and queue them as one mutation. */
    $submit(calls: readonly sync.Call[]): Submission<void> {
        return this.$mutation(async (mutation) => {
            for (const entry of calls) {
                const { object, name } = this.$method(entry);
                const { input, release, edition } = entry;
                await mutation.call(object, name, input, { release, edition });
            }
        });
    }

    /** Check out a branch by identifier, following its rows, or the main line if undefined. */
    async $checkout(branch: string | undefined): Promise<void> {
        // follow the branch's rows into the replica
        const types = this.$branch;
        if (branch !== undefined && types === undefined) {
            throw new TypeError("a client without branch types cannot check out a branch");
        }
        await Promise.all(this.#branchFollows.map((follow) => follow.close()));
        this.#branchFollows =
            branch === undefined || types === undefined
                ? []
                : [
                      this.#followRows(types.object, { where: { id: branch } }),
                      this.#followRows(types.change, { where: { parentId: branch } }),
                  ];

        // show it over the main line
        await this.$prediction.checkout(this.$database, branch);
    }

    /** Follow the changes a branch makes over the main line, one per object. */
    $diff(branch: string): Subscription<BranchChange[]> {
        const types = this.#requireBranch();

        return this.#followBranch(types.change, branch, () =>
            new Branch(types, this.$database.snapshot(), branch).changes(this.$objects.value),
        );
    }

    /** Follow a branch's calls by their positions, in the order they replay. */
    $entries(branch: string): Subscription<ReadonlyMap<number, BranchEntry>> {
        const types = this.#requireBranch();

        return this.#followBranch(types.entry, branch, () =>
            new Branch(types, this.$database.snapshot(), branch).entries(),
        );
    }

    /** Read the scope's branch types, refusing a client without them. */
    #requireBranch(): BranchType {
        const types = this.$branch;
        if (types === undefined) {
            throw new TypeError("a client without branch types cannot follow a branch");
        }

        return types;
    }

    /** Follow a branch's rows of a type into the replica, reading again after each change. */
    #followBranch<Value>(
        object: ObjectType,
        branch: string,
        read: () => Promise<Value>,
    ): Subscription<Value> {
        const rows = this.#followRows(object, { where: { parentId: branch } });

        return Subscription.from({
            ready: rows.ready,
            read,
            latest: () => undefined,
            async *watch(signal) {
                // read again only once the rows changed, at the rows' position
                let last: { readonly rows: readonly Item[]; readonly value: Value } | undefined;
                for await (const snapshot of Subscription.watch(rows, signal)) {
                    const changed = snapshot.value;
                    const value =
                        last !== undefined && changed === last.rows ? last.value : await read();
                    last = { rows: changed, value };
                    yield { ...snapshot, value };
                }
            },
            close: () => rows.close(),
        });
    }

    /** Read the checked-out branch, absent on the main line. */
    $checkedOut(): Promise<string | undefined> {
        return this.$prediction.checkedOut(this.$database);
    }

    /** Report whether an object type has branches, whose calls stay on the main line. */
    #isBranchType(object: ObjectType): boolean {
        const types = this.$branch;

        return types !== undefined && types.has(object);
    }

    /** Close the client and fail unsettled mutations. */
    async $close(): Promise<void> {
        // stop the scope's queries and declarations, closing the outbox when the client owns the store
        this.#closing.abort(new DOMException("the client closed", "AbortError"));
        (this.#base ?? this).#clients.delete(this);
        this.#stopListening();
        await Promise.all([
            this.#queries.close(),
            this.#declaration,
            ...(this.#base === undefined
                ? [this.#migration, this.#outbox.close(), this.#connections.close()]
                : []),
            ...[...this.#subscriptions].map(({ subscribed }) => subscribed.done),
            ...this.#unfollows,
            this.#callerWrite,
        ]);
        await Promise.all(this.#discards);

        // close the sync once the outbox and connections stopped changing it
        if (this.#base === undefined) {
            this.$sync.close();
        }
    }

    /** Send an unstored event to an object's readers. */
    async $broadcast(object: ObjectType, id: string, event: JsonValue): Promise<void> {
        await this.#remote.broadcast(
            this.$scope,
            { packageId: object.policy.definition.packageId, type: object.name, id },
            event,
        );
    }

    /** Receive events sent to an object until aborted. */
    async *$broadcasts(
        object: ObjectType,
        id: string,
        signal: AbortSignal,
    ): AsyncGenerator<JsonValue> {
        // collect arriving events
        const topic = ObjectReference.key(object.reference(this.$scope, id));
        const complete: JsonValue[] = [];
        let wake = () => DeviceReplica.#idle();
        const listener = (event: JsonValue) => {
            complete.push(event);
            wake();
        };
        const stop = this.$store.listen(topic, listener);
        const abort = () => wake();
        signal.addEventListener("abort", abort);
        try {
            // yield them in order, waiting while none is left
            while (!signal.aborted) {
                const event = complete.shift();
                if (event === undefined) {
                    const { promise, resolve } = Promise.withResolvers<void>();
                    wake = resolve;
                    await promise;
                } else {
                    yield event;
                }
            }
            signal.throwIfAborted();
        } finally {
            signal.removeEventListener("abort", abort);
            stop();
        }
    }

    /** Follow whether the caller has a permission on an object, or on a new one in the scope. */
    $check<Object extends ObjectType>(
        object: Object,
        id: string | null,
        permission: PermissionOf<Object>,
    ): Subscription<boolean> {
        const target = { ...object.typeReference, scope: this.$scope, id };

        return Subscription.map(this.$permissions(target), ({ permissions }) =>
            permissions.includes(permission),
        );
    }

    /**
     * Follow what the caller may do on the scope, an object in it or a new one.
     *
     * A permission that waits for the person to confirm it counts, as its call asks them.
     */
    $permissions(target: PermissionTarget): Subscription<PermissionDecision> {
        // refuse an object another scope decides
        const { packageId, type, scope, id } = target;
        if (scope !== this.$scope && id !== this.$scope) {
            throw new TypeError(`object '${id}' is invalid: neither '${this.$scope}' nor in it`);
        }

        // decide it once the access rows are there
        const database = this.$database;
        const ready = async () => await this.#access();
        const decideAt = async (position: LogPosition): Promise<PermissionDecision> =>
            id === null
                ? await this.#decideNew(this.$type({ packageId, type }))
                : await this.#decideOnce({ packageId, type, scope, id }, position);
        const decide = async (): Promise<PermissionDecision> => {
            await ready();

            return await decideAt(await database.log.position());
        };

        // decide again as access, the caller's groups or the object's parents change
        const isInside = id !== null && id !== this.$scope;
        const isDeciding = (change: Change, lineage: readonly Table[]): boolean => {
            // compare the fields of its two images
            const [before, after] = [Change.before(change), Change.after(change)];
            const isChanged = (field: string) =>
                canonicalize(before?.[field] ?? null) !== canonicalize(after?.[field] ?? null);

            // follow the caller's groups in a replica
            if (change.table === sync.replica) {
                return isChanged("subjects");
            }
            // follow the object's row, and another as it comes, goes or moves
            else if (lineage.includes(change.table)) {
                return (
                    Change.image(change)["id"] === id ||
                    change.operation !== "update" ||
                    isChanged("parent")
                );
            }

            return true;
        };
        const readLineage = () => (isInside ? this.#lineage(this.$type({ packageId, type })) : []);
        const changes = async function* (
            signal: AbortSignal,
        ): AsyncGenerator<QuerySnapshot<PermissionDecision>> {
            const lineage = readLineage();
            const tables = [...decisionTables, accessGrant, sync.replica, ...lineage];
            while (!signal.aborted) {
                // decide at the log's position
                await ready();
                const position = await database.log.position();
                let value = await decideAt(position);
                yield { value, position, isComplete: true };

                // follow every advance, restarting once compacted away
                try {
                    const selection = { tables, after: position.sequence };
                    const options = { isAdvancing: true };
                    for await (const page of database.log.follow(selection, signal, options)) {
                        // decide again after a change
                        value = page.changes.some((change) => isDeciding(change, lineage))
                            ? await decide()
                            : value;
                        const at = { ...position, sequence: page.sequence };
                        yield { value, position: at, isComplete: true };
                    }
                } catch (error) {
                    // fail on anything but compacted changes
                    if (!DatabaseError.is(error, "CHANGES_NOT_FOUND")) {
                        throw error;
                    }
                }
            }
        };

        return Subscription.from({
            ready: this.#access(),
            read: decide,
            latest: () => undefined,
            watch: (signal) => this.#current({ isRefused: () => false }, signal, changes),
            close: async () => {},
        });
    }

    /** Decide what the caller may do on an object, once for all who ask at a log position. */
    async #decideOnce(
        reference: ObjectReference,
        position: LogPosition,
    ): Promise<PermissionDecision> {
        // join a decision that runs since the same position
        const key = canonicalize([ObjectReference.parse(reference), position]);
        const running = this.#decisions.get(key);
        if (running !== undefined) {
            return await running;
        }

        // else decide it, and forget the decision once made
        const deciding = this.#decideObject(reference);
        this.#decisions.set(key, deciding);
        try {
            return await deciding;
        } finally {
            this.#decisions.delete(key);
        }
    }

    /** Decide what the caller may do on an object. */
    async #decideObject(reference: ObjectReference): Promise<PermissionDecision> {
        // decide the permissions of its type together
        const { authorization, declared } = await this.#confirmed(reference);
        const granted = await authorization.granted(declared, reference);
        const permissions = granted.map(({ name }) => name);

        // read the row of a type with phases, or one stacks declare
        const object = this.$objects.value.find((each) => each.isTypeOf(reference));
        if (
            object === undefined ||
            (object.lifecycle.phases.length === 1 && !object.isDeclarable())
        ) {
            return { permissions, phase: "live", manager: null };
        }
        const row = await this.$database
            .snapshot()
            .read<Table>(object.table)
            .findFirst({ where: { id: object.identifier(reference.id) } });
        if (row === undefined) {
            return { permissions, phase: "live", manager: null };
        }
        const phase = object.lifecycle.phase(row, this.$environment.clock.now());

        // read what manages it
        const { managerInstallationId, managerObject, detachedFields, detachedAt } = row;
        const isManaged =
            object.isDeclarable() && managerInstallationId !== null && detachedAt === null;
        const manager = isManaged
            ? PermissionDecision.shape.manager.parse({
                  managerInstallationId,
                  managerObject,
                  detachedFields,
              })
            : null;

        return { permissions, phase, manager };
    }

    /** Decide what the caller may do on a new object of a type, on the row it would have. */
    async #decideNew(object: ObjectType): Promise<PermissionDecision> {
        // read the row it would have, none for a caller of a kind that does not create it
        const scope = this.$scope;
        const { authorization, declared, caller } = await this.#confirmed(object.typeReference);
        const id = object.generateId(this.$environment);
        const row = object.newRow(caller.subject, scope, id);

        // write the package the caller acts for
        const { package: attribute } = object.policy.definition;
        const [packageId] = (Grant.permissions(caller) ?? []).flatMap(({ permission }) =>
            typeof permission === "string" || "type" in permission ? [] : [permission.packageId],
        );
        const column =
            attribute === undefined || packageId === undefined
                ? {}
                : {
                      [TableMapping.attribute(
                          this.$store.authorizer.schema.requireMapping(object.typeReference),
                          attribute,
                      )]: packageId,
                  };
        const rows = row === undefined ? [] : [{ ...row, ...column }];

        // decide each permission on it
        const permissions = await Promise.all(
            declared.map(async (permission) => {
                const { permitted } = await authorization.checkRows(permission, scope, rows);

                return permitted.has(0) ? [permission.name] : [];
            }),
        );

        return { permissions: permissions.flat(), phase: "live", manager: null };
    }

    /** Authorize the caller for the permissions of a type, as if they confirmed them now. */
    async #confirmed(type: sync.ObjectTypeReference): Promise<{
        readonly authorization: Authorization;
        readonly declared: readonly PermissionReference[];
        readonly caller: AccessContext;
    }> {
        // read the type's permissions
        const { packageId, type: name } = type;
        const { schema: access } = this.$store.authorizer;
        const { permissions } = access.policy({ packageId, type: name }).definition;
        const declared = Object.keys(permissions).map((permission) =>
            PermissionReference.parse({ packageId, type: name, name: permission }),
        );

        // confirm them together, as a confirmation raises the caller's assurance for each
        const context = await this.$store.callerContext(this.$scope, this.$database);
        const [first] = declared;
        const caller =
            first === undefined
                ? context
                : AccessContext.confirm(context, first, HIGHEST_ASSURANCE);
        const transaction = Transaction.reading(this.$database);
        const authorization = await this.$store.authorize(transaction, this.$scope, caller);

        return { authorization, declared, caller };
    }

    /** List the tables of a type and of the types its objects may be under, at any depth. */
    #lineage(object: ObjectType): readonly Table[] {
        // add the types above each type found
        const types = new Set([object]);
        for (const { parent } of types) {
            const above = parent === undefined ? [] : parent.object;
            for (const type of above === "any" ? this.$objects.value : [above].flat()) {
                types.add(type);
            }
        }

        return [...types].map((type) => type.table);
    }

    /** Push the queued mutations and follow the open queries until aborted. */
    async $run(signal: AbortSignal): Promise<void> {
        // refuse running a scope client, whose base runs the shared store
        if (this.#base !== undefined) {
            throw new TypeError(`cannot run client '${this.$scope}': its base client runs it`);
        }

        // push and follow in a group, joined before the run ends
        const group = new TaskGroup(signal);
        group.run(async (running) => await this.$push(running));
        group.run(async (running) => await this.$follow(running));
        await group.join();
        signal.throwIfAborted();
    }

    /** Push the queued mutations in order until aborted. */
    $push(signal: AbortSignal): Promise<void> {
        return this.#outbox.push(signal);
    }

    /** Follow the open queries and the caller's access rows through the store until aborted. */
    async $follow(signal: AbortSignal): Promise<void> {
        await this.$store.run(signal);
    }

    /** Store an OTLP export gzip-compressed until delivered. */
    async $export(signal: OtlpSignal, body: Uint8Array): Promise<void> {
        // store it compressed, failing loudly once the device's storage is full
        const id = Uuid.v7(this.$environment);
        const compressed = await this.#pipe(body, this.$environment.compression.compress("gzip"));
        await this.$database.insert(otlpExport).values({ id, signal, body: compressed });
        await this.#trim();

        // wake the delivery
        this.#exported.notify();
    }

    /** Drop the older half of the stored exports once they pass their limit, warning of it. */
    async #trim(): Promise<void> {
        // sum the exports in the database, and leave them within the limit
        const bytes = sql`length(${otlpExport.body})`.mapWith(Number);
        const [stored] = await this.$database
            .select({ bytes: sql`total(${bytes})`.mapWith(Number) })
            .from(otlpExport);
        if (stored === undefined || stored.bytes <= OTLP_STORAGE_BYTES) {
            return;
        }

        // find the oldest exports past half of the limit
        const exports = await this.$database
            .select({ id: otlpExport.id, bytes })
            .from(otlpExport)
            .orderBy(asc(otlpExport.id));
        const dropped: string[] = [];
        let left = stored.bytes;
        for (const each of exports) {
            if (left <= OTLP_STORAGE_BYTES / 2) {
                break;
            }
            dropped.push(each.id);
            left -= each.bytes;
        }

        // drop them, up to the newest of them
        const newest = present(dropped.at(-1), "the exports past the limit");
        await this.$database.delete(otlpExport).where(lte(otlpExport.id, newest));
        this.#instruments.log.warn("destack.telemetry.dropped", {
            "destack.telemetry.exports": dropped.length,
        });
    }

    /** Forget the stored OTLP exports. */
    async $forget(): Promise<void> {
        await this.$database.delete(otlpExport);
    }

    /** Send the stored OTLP exports oldest first until aborted, waiting out failures. */
    async $deliver(send: OtlpSend, signal: AbortSignal): Promise<void> {
        // back off by the party
        const { clock, network } = this.$environment;
        const backoff = new Backoff(OTLP_DELIVERY_RETRY, clock, network, (failures) =>
            RetryPolicy.draw(`${this.$party} telemetry ${failures}`),
        );
        while (!signal.aborted) {
            // wait for an export, stored now or before
            const exported = this.#exported.signal;
            const [next] = await this.$database
                .select()
                .from(otlpExport)
                .orderBy(asc(otlpExport.id))
                .limit(1);
            if (next === undefined) {
                await waitAborted(signal, exported);
            }
            // send it decompressed, then forget it once taken, or once its origin refuses it for good
            else {
                await this.#attempt(next, send, backoff, signal);
            }
        }
        signal.throwIfAborted();
    }

    /** Send a stored OTLP export, forgetting it once taken or refused as malformed. */
    async #attempt(
        stored: Select<typeof otlpExport>,
        send: OtlpSend,
        backoff: Backoff,
        signal: AbortSignal,
    ): Promise<void> {
        try {
            const decompress = this.$environment.compression.decompress("gzip");
            const body = await this.#pipe(stored.body, decompress);
            const timeout = this.$environment.clock.timeout(OtlpExporter.DEFAULT_TIMEOUT);
            await send(stored.signal, body, AbortSignal.any([signal, timeout]));
            await this.$database.delete(otlpExport).where(eq(otlpExport.id, stored.id));
            backoff.reset();
        } catch (error) {
            // stop on abort, drop and report an export refused as malformed, and retry any other,
            //  warning at its first failure
            if (signal.aborted) {
                throw signal.reason;
            } else if (REFUSED_EXPORT_CODES.has(Failure.of(error).code)) {
                await this.$database.delete(otlpExport).where(eq(otlpExport.id, stored.id));
                globalThis.reportError(error);
            } else {
                if (backoff.failures === 0) {
                    this.#instruments.captureException(error, { level: "warn" });
                }
                backoff.fail();
                await backoff.wait(signal);
            }
        }
    }

    /** Pass bytes through a compression stream. */
    async #pipe(bytes: Uint8Array, stream: CompressionPair): Promise<Uint8Array> {
        const coded = Pipe.through(new Blob([bytes.slice()]).stream(), stream);

        return new Uint8Array(await new Response(coded).arrayBuffer());
    }

    /** Read and call one of the client's object types, refusing one it does not hold. */
    $collection<Object extends ObjectType>(
        object: Object,
    ): ObjectCollection<Object, Objects[keyof Objects]> {
        // require a type the client holds
        if (!this.$objects.value.some((type) => type.same(object))) {
            throw new TypeError(`object '${object.name}' unknown to the client`);
        }

        return ObjectCollection.of(this.$source, object, () => this.$context());
    }

    /** Call an object type's method that reads by name at its home, refusing a local object's. */
    $ask(
        object: ObjectType,
        name: string,
        input: JsonObject,
        actor?: Subject,
        version = object.version(name),
    ): Promise<unknown> {
        // refuse a local object, which only its queries read
        if (object.storage === "local") {
            throw new TypeError(
                `read of local object '${object.name}' is invalid: must use its queries`,
            );
        }

        return this.#recordCall(object, name, input, version).then((call) =>
            this.#remote.call(this.$scope, call, this.#signer(actor)),
        );
    }

    /** Follow a query's items live over the local replica with predictions until closed. */
    #followRows(
        object: ObjectType,
        query: Omit<ObjectQueryInput, "object" | "package">,
        source: QuerySource = "home",
    ): Subscription<readonly Item[]> & Pick<QueryFollow, "compile"> {
        // follow the query, tracing how long the replica takes to have it
        const followed = this.#follow(object, query, source);
        const { compile, named } = followed;
        this.#traceReady(object, followed);

        // trace each read with the query's filter and the rows it found
        const attributes = this.#attributes(object, query);
        const read = async () =>
            await this.#instruments.span("destack.client.query.read", attributes, async (span) => {
                // read the items
                const name = await named;
                const items = await DeviceReplica.#readComplete(followed, () =>
                    this.#rows(name, compile(), followed.extent),
                );
                span.setAttribute("destack.query.rows", items.length);

                return items;
            });

        return {
            compile,
            ...Subscription.from({
                ready: followed.ready,
                read,
                latest: () => undefined,
                watch: (signal) =>
                    this.#refusal.watch(
                        (stop) =>
                            this.#complete(
                                followed,
                                (name, extent, halt) => this.#watch(name, followed, extent, halt),
                                stop,
                                attributes,
                            ),
                        signal,
                        this.#closing.signal,
                    ),
                close: () => followed.close(),
            }),
        };
    }

    /** Describe a query for telemetry: its type, scope and filter. */
    #attributes(
        object: ObjectType,
        query: Omit<ObjectQueryInput, "object" | "package">,
    ): Readonly<Record<string, string>> {
        return {
            "destack.object.type": object.name,
            "destack.scope.id": this.#readScope(object),
            "destack.query.where": Condition.mask(query.where ?? {}),
        };
    }

    /** Trace how long a query takes until the replica has it, by type, scope and containment. */
    #traceReady(object: ObjectType, followed: QueryFollow): void {
        const attributes = {
            "destack.object.type": object.name,
            "destack.scope.id": this.#readScope(object),
            "destack.query.containment": followed.containment,
        };
        const traced = this.#instruments.span(
            "destack.client.query.ready",
            attributes,
            () => followed.ready,
        );

        // observe a refusal, which the query's own reader takes
        traced.catch(() => undefined);
    }

    /** Follow an aggregate query's groups live over the local replica until closed. */
    #followGroups(
        object: ObjectType,
        query: Omit<ObjectQueryInput, "object" | "package">,
    ): Subscription<readonly sync.AggregateGroup[]> {
        // read local groups here, and other groups through their replica
        const followed = this.#follow(object, query);
        const { compile, named } = followed;
        this.#traceReady(object, followed);
        const attributes = this.#attributes(object, query);

        return Subscription.from({
            ready: followed.ready,
            read: async () => {
                const name = await named;

                return await DeviceReplica.#readComplete(followed, () =>
                    this.#groups(object, name, compile(), followed.extent),
                );
            },
            latest: () => undefined,
            watch: (signal) =>
                this.#refusal.watch(
                    (stop) =>
                        this.#complete(
                            followed,
                            (name, extent, halt) =>
                                this.#watchResults(name, followed, extent, halt),
                            stop,
                            attributes,
                        ),
                    signal,
                    this.#closing.signal,
                ),
            close: () => followed.close(),
        });
    }

    /** Follow a query in its open form over the local replica until closed. */
    #follow(
        object: ObjectType,
        query: Omit<ObjectQueryInput, "object" | "package">,
        source: QuerySource = "home",
    ): QueryFollow {
        // follow the storage query and its lookups, each time until the replica has it
        const { split, ...compiler } = this.#prepare(object, query);
        const closed = new AbortController();
        const signal = AbortSignal.any([closed.signal, this.#closing.signal]);
        const synced = Promise.withResolvers<void>();
        const complete = Promise.withResolvers<void>();
        complete.promise.catch(() => {});
        const follow = (): StorageFollow => {
            // settle by the first follow that the replica has
            const ended = new AbortController();
            const stopped = AbortSignal.any([signal, ended.signal]);
            const subscribed = this.#subscribe(split, stopped, source);
            for (const [settled, { resolve, reject }] of [
                [subscribed.ready, synced],
                [subscribed.complete, complete],
            ] as const) {
                settled.then(resolve, (error: unknown) => {
                    // leave only a follow that another one replaces
                    if (signal.aborted || !ended.signal.aborted) {
                        reject(error);
                    }
                });
            }

            return {
                ...subscribed,
                unfollow: async (ttl) => {
                    // stop its lookups, ignoring a failure
                    ended.abort();
                    await Promise.allSettled([subscribed.done]);
                    await subscribed.unfollow(ttl);
                },
            };
        };

        // follow it again over later types, unless they refuse it
        const open: OpenFollow = {
            subscribed: follow(),
            refollow: async () => {
                if (compiler.isRefused()) {
                    return;
                }

                // start the next follow before the former ends
                const former = open.subscribed;
                open.subscribed = follow();
                this.#subscriptions.add(open);
                await open.subscribed.named;
                await former.unfollow({});
            },
        };
        if (source === "home") {
            this.#subscriptions.add(open);
        }

        // settle once the replica has the query, and the caller's access for objects it follows, or refused
        const isLocal = object.storage === "local";
        const accessed = isLocal ? true : this.#access();
        const replicated = Promise.all([synced.promise, accessed]).then(() => {});
        const connection = ObjectConnectionState.refusal(this.#connections.connection.value);
        const refused = isLocal
            ? [this.#refusal.failed]
            : [
                  this.#refusal.failed,
                  connection === undefined
                      ? this.#connectionRefusal.failed
                      : Promise.reject(connection),
              ];
        const ready = Promise.race([replicated, ...refused]).catch((error: unknown) => {
            // settle once closed
            if (error !== signal.reason) {
                throw error;
            }
        });
        ready.catch(() => {});

        // hide the orphans once the query is complete
        let isFollowed = false;
        const discard = async () => {
            try {
                await this.#discard(await open.subscribed.named, compiler.compile());
            } catch (error) {
                if (!this.#closing.signal.aborted) {
                    globalThis.reportError(error);
                }
            }
        };
        replicated.then(
            () => {
                isFollowed = true;
                if (!isLocal && !signal.aborted) {
                    // let the client close after the removal
                    const discarded = discard().finally(() => this.#discards.delete(discarded));
                    this.#discards.add(discarded);
                }
            },
            () => {},
        );

        return {
            ...compiler,
            containment: open.subscribed.containment,
            get extent() {
                return isFollowed ? "followed" : "every";
            },
            digest: DeviceReplica.#queryName(split.query, this.$environment.crypto),
            named: open.subscribed.named,
            ready,
            complete: complete.promise,
            isPending: () => open.subscribed.isPending(),
            close: async () => {
                // stop following, ignoring a failure
                closed.abort(new DOMException("the query closed", "AbortError"));
                await Promise.allSettled([open.subscribed.done]);
                this.#subscriptions.delete(open);

                // unfollow its shapes at once, as its cache kept it for its time to live,
                //  and leave a closed client's shapes to its next open
                if (!this.#closing.signal.aborted) {
                    const unfollow = open.subscribed.unfollow({});
                    this.#unfollows.add(unfollow);
                    await unfollow.finally(() => this.#unfollows.delete(unfollow));
                }
            },
        };
    }

    /** Find a query's items once, following the query for a while unless the replica holds it. */
    async #find(
        object: ObjectType,
        query: Omit<ObjectQueryInput, "object" | "package">,
    ): Promise<readonly FindResult[]> {
        // read the items over the types once the replica has the query
        const { name, compile } = await this.#acquire(object, query);
        const compiled = compile();
        const items = await this.#rows(name, compiled, "followed");

        return items.map((item) => ObjectQuery.select(item, query, compiled, this.$objects.value));
    }

    /** Get objects by reference from the replica when it has them all, else find them. */
    async #get(
        object: ObjectType,
        query: Omit<ObjectQueryInput, "object" | "package">,
        references: readonly { readonly scope?: string; readonly id: string }[],
    ): Promise<readonly FindResult[]> {
        // read the addressed objects the replica has, without following them
        const { split, compile } = this.#prepare(object, query);
        const name = await DeviceReplica.#queryName(split.query, this.$environment.crypto);
        const compiled = compile();
        const isOnline = this.#connections.connection.value.status === "online";
        const items = await this.#rows(name, compiled, isOnline ? "followed" : "every");

        // answer once every reference is here, else wait for the home
        if (items.length === references.length) {
            return items.map((item) =>
                ObjectQuery.select(item, query, compiled, this.$objects.value),
            );
        }

        return await this.#find(object, query);
    }

    /** Measure an aggregate query's groups once, following it for a while. */
    async #measure(
        object: ObjectType,
        query: Omit<ObjectQueryInput, "object" | "package">,
    ): Promise<readonly sync.AggregateGroup[]> {
        const { name, compile } = await this.#acquire(object, query);

        return await this.#groups(object, name, compile(), "followed");
    }

    /** Delete the orphans of a complete query. */
    async #discard(name: string, query: sync.Query): Promise<void> {
        // skip an aggregate query, which shows no rows, and a device without orphans
        const replicas = new sync.ReplicaSet(this.$database);
        if (query.aggregate !== undefined || !(await replicas.hasOrphans())) {
            return;
        }

        // delete the orphans among the results
        const items = await this.#items(name, query, "every");
        for (const [table, keys] of DeviceReplica.#keysShown(query, items)) {
            await replicas.deleteOrphans(table, keys);
        }
    }

    /** List the row keys of some results, by table. */
    static #keysShown(
        query: sync.Query,
        items: readonly Item[],
        keys: Map<Table, string[]> = new Map<Table, string[]>(),
    ): Map<Table, string[]> {
        // add the rows of the query
        const known = keys.get(query.table) ?? [];
        keys.set(query.table, [...known, ...items.map(({ row }) => Key.name(query.table, row))]);

        // add the rows of each relation
        for (const relation of Object.keys(query.with ?? {})) {
            const related = items.flatMap((item) => item.with[relation] ?? []);
            DeviceReplica.#keysShown(sync.included(query, relation).query, related, keys);
        }

        return keys;
    }

    /** Read once, and again when a release replaced the types during the read. */
    async #once<Result>(read: () => Promise<Result>): Promise<Result> {
        for (;;) {
            // read over the types served now
            const { replacing } = this.#local;
            const [outcome] = await Promise.allSettled([read()]);

            // answer unless they were replaced meanwhile
            if (!replacing.aborted) {
                if (outcome.status === "rejected") {
                    throw outcome.reason;
                }

                return outcome.value;
            }
        }
    }

    /** Follow a query and its lookups for a while, once the replica has them, to read it once. */
    async #acquire(
        object: ObjectType,
        query: Omit<ObjectQueryInput, "object" | "package">,
    ): Promise<{ readonly name: string } & Pick<QueryFollow, "compile">> {
        // hold the storage query and its lookups, with the caller's access for objects it follows
        const { split, compile } = this.#prepare(object, query);
        const accessed = object.storage === "local" ? true : this.#access();
        const leased = Promise.all([this.#lease(split), accessed]);
        const [name] = await Promise.race([leased, this.#refusal.failed]);

        return { name, compile };
    }

    /** Lease a storage query and the rows its lookups key for a query's time to live. */
    async #lease(split: StorageQuery): Promise<string> {
        // take a local query's digest, or follow a followed one through its shape or one that contains it
        const isFollowed = this.#isFollowed(split.object);
        const { shape, containment } = this.#shapeOf(split);
        if (isFollowed) {
            await this.$store.acquire(shape, QUERY_TTL);
        }
        const isCreated = isFollowed && (await this.#isCreated(split));
        const isMeasured = isFollowed && containment !== "contained" && !isCreated;
        const name = await this.#name(split, isMeasured);
        if (split.lookups.length === 0) {
            return name;
        }

        // lease the rows each lookup keys among the query's rows
        const rows = await this.#items(name, this.#compile(split.query), "every");
        const keyed = split.lookups.map((lookup) => ({
            lookup,
            keys: DeviceReplica.#keysOf(rows, lookup),
        }));
        await Promise.all(
            keyed
                .filter(({ keys }) => keys.length > 0)
                .map(({ lookup, keys }) => this.#lease(DeviceReplica.#keyedTarget(lookup, keys))),
        );

        return name;
    }

    /** Split a query of a known type by origin, and compile it whole. */
    #prepare(
        object: ObjectType,
        query: Omit<ObjectQueryInput, "object" | "package">,
    ): { readonly split: StorageQuery } & QueryCompiler {
        // refuse a type the client lacks
        if (!this.$objects.value.some((type) => type.same(object))) {
            throw new TypeError(`object '${object.name}' unknown to the client`);
        }

        // split it by origin, and compile it whole
        const split = this.#split(object, query);
        const whole = ObjectQueryInput.parse({
            object: object.name,
            package: object.package.id,
            ...query,
        });

        // refuse a condition past its limit
        const compiler = this.#compiler(whole);
        const compiled = compiler.compile();
        Condition.resolve(compiled.where ?? {}, Namespace.fields(compiled.table));

        return { split, ...compiler };
    }

    /** Read a query's rows from the replica, recording how long the read takes. */
    async #rows(name: string, query: sync.Query, extent: Extent): Promise<readonly Item[]> {
        // time the read
        const started = this.$environment.telemetry.monotonic.now();
        const items = await this.#items(name, query, extent);
        const seconds = (this.$environment.telemetry.monotonic.now() - started) / MILLISECONDS;
        this.#reads.record(seconds);

        return items;
    }

    /** Read an aggregate query's groups: local ones here, others through their replica. */
    async #groups(
        object: ObjectType,
        name: string,
        query: sync.Query,
        extent: Extent,
    ): Promise<readonly sync.AggregateGroup[]> {
        // read the groups of reads the source does not name here: local and contained ones
        if (DeviceReplica.#isLocalRead(name)) {
            return await this.#results(name, query, extent);
        }

        // read other groups through their replica, durable ones predicted
        const isDurable = object.storage === "durable";

        return await this.#replica(object.publication).results(
            this.$database,
            name,
            query,
            isDurable ? this.$prediction : undefined,
        );
    }

    /** Search the objects of some types live, the best and newest first, all for an empty text. */
    $search(text: string, options: SearchOptions): Subscription<SearchResult> {
        return Subscription.defer(async () => {
            // search the given types, else the scope's, that the caller may list
            const types = await this.#listable(
                options.types ??
                    this.$objects.value.filter((type) => type.isSearchableIn(this.$scope)),
            );
            const resolved = SearchOptions.narrow({ ...options, types });

            // log how the scope searches
            const status = this.#connections.connection.value.status;
            const hasDeviceOnly = resolved.types.some(
                (type) => type.storage === "local" || !type.isSearchable,
            );
            const isLocal =
                options.types?.length === 0 ||
                status !== "online" ||
                (options.types !== undefined &&
                    resolved.types.length > 0 &&
                    resolved.types.every((type) => type.storage === "local"));
            this.#instruments.log.debug("destack.client.search", {
                "destack.scope.id": this.$scope,
                "destack.search.types": types.length,
                "destack.connection.status": status,
                "destack.search.server": !isLocal,
            });

            // search locally only for an empty type list, device-only types, or without the server
            if (isLocal) {
                return this.#localSearch(text, resolved);
            }

            // merge the server's hits and facets across the space with those on the device
            const local = this.#localSearch(text, {
                ...resolved,
                typos: "keep",
                ...(hasDeviceOnly ? {} : { facets: false }),
            });

            return this.#hybridSearch(local, text, options);
        });
    }

    /** Read the types among some whose listing the caller's permissions allow. */
    async #listable(types: readonly ObjectType[]): Promise<readonly ObjectType[]> {
        // list every type for an unlimited caller
        const caller = await this.$store.callerContext(this.$scope, this.$database);
        if (!Caller.isLimited(caller)) {
            return types;
        }

        // decide a grant over the caller's access rows
        await this.#access();
        const { access } = await this.$store.authorize(
            Transaction.reading(this.$database),
            this.$scope,
            caller,
        );
        const listable = types.filter(
            (type) => type.listing === undefined || access.isGrantable(type.listing),
        );

        // log the types the grant leaves out
        const refused = types.filter((type) => !listable.includes(type));
        if (refused.length > 0) {
            this.#instruments.log.debug("destack.search.refused", {
                "destack.scope.id": this.$scope,
                "destack.object.types": refused.map((type) => type.key).join(" "),
                "destack.caller.subject": Subject.key(caller.subject),
                "destack.caller.actors": caller.actors.map((actor) => Subject.key(actor)).join(" "),
                ...(access.permissions === undefined
                    ? {}
                    : { "destack.grant.permissions": access.permissions.length }),
            });
        }

        return listable;
    }

    /** Run the local live search subscription with optional typo correction. */
    #localSearch(
        text: string,
        resolved: SearchOptions & { readonly types: readonly ObjectType[] },
    ): Subscription<SearchResult> {
        // search the text as it is
        const search = Subscription.map(this.#search(text, resolved), (result) => ({
            ...result,
            isCorrected: false,
        }));
        if (resolved.typos !== "correct") {
            return search;
        }

        // search with typo correction while the text itself finds nothing
        return Subscription.either(
            search,
            ({ hits }) => hits.length === 0,
            async () => {
                const corrected = await this.#correct(text, resolved);

                return corrected === undefined
                    ? undefined
                    : Subscription.map(this.#search(corrected, resolved), (result) => ({
                          ...result,
                          isCorrected: true,
                      }));
            },
        );
    }

    /** Merge instant local/predicted replica hits with full-space server `search_document` hits. */
    #hybridSearch(
        local: Subscription<SearchResult>,
        text: string,
        options: SearchOptions,
    ): Subscription<SearchResult> {
        // search on the server in parallel, aborting cleanly on close
        const aborting = new AbortController();
        const request = SearchRequest.of(this.$scope, text, options);
        let remoteResult: SearchResult | undefined;
        let remoteStarted: Promise<void> | undefined;
        const startRemote = (isThrottled: boolean): Promise<void> => {
            if (remoteStarted !== undefined) {
                return remoteStarted;
            }
            remoteStarted = this.#instruments
                .span(
                    "destack.client.search.remote",
                    { "destack.scope.id": this.$scope },
                    async (span) => {
                        // throttle rapid typing so intermediate keystrokes cancel before hitting the server
                        if (isThrottled && text.trim() !== "") {
                            await this.#searchThrottle.pace(text, aborting.signal);
                        }

                        // ask the server for its hits
                        const result = await this.#remote.search(request, aborting.signal);
                        span.setAttribute("destack.search.hits", result.hits.length);

                        // declare the hit types the device lacks, as a view declares another app's types
                        await this.$declare(
                            result.hits.map(({ reference: { packageId, type } }) => ({
                                packageId,
                                type,
                            })),
                        );

                        return result;
                    },
                )
                .then(
                    (result) => {
                        remoteResult = result;
                    },
                    // end quietly only once closed, failing the search otherwise
                    (error: unknown) => {
                        if (!aborting.signal.aborted) {
                            throw error;
                        }
                    },
                );
            // let reads and watches take a failure, leaving none unhandled without them
            remoteStarted.catch(() => undefined);

            return remoteStarted;
        };

        return Subscription.from({
            ready: local.ready,
            read: async () =>
                await this.#instruments.span(
                    "destack.client.search.read",
                    { "destack.scope.id": this.$scope },
                    async (span) => {
                        // merge the local hits with the server's
                        const [localValue] = await Promise.all([local.read(), startRemote(false)]);
                        const merged = mergeSearchResults(localValue, remoteResult, options);
                        span.setAttribute("destack.search.local", localValue.hits.length);
                        span.setAttribute("destack.search.hits", merged.hits.length);

                        return merged;
                    },
                ),
            latest: () => {
                const current = local.latest();
                if (current === undefined) {
                    return undefined;
                }

                return {
                    ...current,
                    value: mergeSearchResults(current.value, remoteResult, options),
                };
            },
            async *watch(signal) {
                // stream local updates as they arrive and merge the remote result once it settles
                const remoteReady = startRemote(true);
                const iterator = Subscription.watch(local, signal)[Symbol.asyncIterator]();
                const aborted = waitAborted(signal);
                let latest: QuerySnapshot<SearchResult> | undefined;
                let isRemoteMerged = false;

                // start the first local read and keep an aborted read handled on exit
                let pendingLocal: Promise<IteratorResult<QuerySnapshot<SearchResult>>> | undefined =
                    iterator.next();
                pendingLocal.catch(() => undefined);
                try {
                    // follow both until aborted, or until the local read ended and the server answered
                    while (!signal.aborted && !(pendingLocal === undefined && isRemoteMerged)) {
                        // race the next local update against the one-shot remote completion
                        const event = await Promise.race([
                            ...(pendingLocal === undefined
                                ? []
                                : [
                                      pendingLocal.then((result) => ({
                                          kind: "local" as const,
                                          result,
                                      })),
                                  ]),
                            aborted.then(() => ({ kind: "abort" as const })),
                            ...(isRemoteMerged
                                ? []
                                : [remoteReady.then(() => ({ kind: "remote" as const }))]),
                        ]);

                        // exit on abort
                        if (event.kind === "abort") {
                            break;
                        }
                        // re-emit the latest local snapshot merged with the server hits
                        else if (event.kind === "remote") {
                            isRemoteMerged = true;
                            if (latest !== undefined && remoteResult !== undefined) {
                                yield {
                                    ...latest,
                                    value: mergeSearchResults(latest.value, remoteResult, options),
                                };
                            }
                        }
                        // wait for the server alone once the local read ended, as one of no type does
                        else if (event.result.done === true) {
                            pendingLocal = undefined;
                        }
                        // emit each local snapshot at once, incomplete before the server's hits
                        else {
                            latest = event.result.value;
                            pendingLocal = iterator.next();
                            pendingLocal.catch(() => undefined);
                            yield {
                                ...latest,
                                value: mergeSearchResults(latest.value, remoteResult, options),
                                isComplete: latest.isComplete && isRemoteMerged,
                            };
                        }
                    }
                } finally {
                    await iterator.return?.(undefined).catch(() => undefined);
                }
            },
            close: async () => {
                aborting.abort();
                await local.close();
            },
        });
    }

    /** Search the objects of some types by a text as it is. */
    #search(
        text: string,
        options: SearchOptions & { readonly types: readonly ObjectType[] },
    ): Subscription<Omit<SearchResult, "isCorrected">> {
        // match the words of each type's objects, scored by the columns it searches
        const search = Search.of(text);
        const where = search.isEmpty ? {} : { SEARCH: search.words.join(" ") };

        // match text only in types with their own full text, the home finding the others by it
        const texted = search.isEmpty
            ? options.types
            : options.types.filter((type) => type.isTextSearched);

        // match only types with the condition's fields and the permission
        const { where: condition, permission } = options;
        const types = texted.filter((type) => SearchOptions.covers(type, options));
        const members = Object.fromEntries(
            types.map((type) => [
                type.key,
                this.$collection(type).findMany({
                    where: { AND: [condition ?? {}, where] },
                    ...(permission === undefined ? {} : { permission }),
                    extras: { relevance: relevanceOf(type, search), changed: changedOf(type) },
                }),
            ]),
        );
        const byKey = new Map(types.map((type) => [type.key, type]));
        const isCounted = options.facets === true;
        const union = this.$union(members, {
            // end with the newest object, so a larger limit begins with the same ones
            orderBy:
                options.sort === "edited"
                    ? { changed: "desc", relevance: "desc", id: "desc" }
                    : { relevance: "desc", changed: "desc", id: "desc" },
            limit: isCounted ? Math.max(options.limit, SEARCH_LIMIT) : options.limit,
            // follow only the types the server's index leaves out, as it finds the others
            source: (type) => (type.isSearchable ? "device" : "home"),
        });

        return Subscription.map(union, (entries) => {
            // read each matched object with its type
            const matched = entries.map(({ name, row: read }) => {
                const type = found(byKey, name);
                const { relevance, changed: _changed, ...row } = JsonValue.object(read);

                return { type, row, relevance: schema.number().parse(relevance) };
            });

            // count every match, as the server counts its documents
            const facets: Record<string, Record<string, number>> = {};
            if (isCounted) {
                for (const { type, row } of matched) {
                    SearchIndex.tally(facets, {
                        type: type.name,
                        packageId: type.policy.definition.packageId,
                        ...SearchProjector.facets(type, row),
                    });
                }
            }

            // list the best matches, each with its excerpt
            const hits = matched.slice(0, options.limit).map(({ type, row, relevance }): Hit => {
                const excerpt = type.excerpt(row, search) ?? startOf(type, row);

                return {
                    reference: type.reference(this.$scope, schema.string().parse(row["id"])),
                    row,
                    relevance,
                    ...(excerpt === undefined ? {} : { excerpt }),
                };
            });

            return { text, hits, ...(isCounted ? { facets } : {}) };
        });
    }

    /** Correct a search text that finds nothing on this device, falling back to the store index. */
    async #correct(
        text: string,
        options: SearchOptions & { readonly types: readonly ObjectType[] },
    ): Promise<string | undefined> {
        // replace each word by the closest of the types' local indexes, leaving out one like none
        const tables = options.types.flatMap((type) => [
            type.table,
            ...(type.text.length === 0 ? [] : [textChunkTable]),
        ]);
        const indexes = [...new Set(tables)].flatMap((table) => table[TABLE].fullText ?? []);
        const { words } = Search.of(text);
        const closest = await Promise.all(
            words.map(async (word, index) => {
                // keep a word with a digit, such as an identifier's or a date's
                if (DIGIT.test(word)) {
                    return word;
                }
                const terms = await Promise.all(
                    indexes.map((each) => each.terms(this.$database, word)),
                );

                return Search.closest(word, terms.flat(), index === words.length - 1);
            }),
        );

        // leave out the last other words until the rest finds something on this device
        let kept = closest.filter((word) => word !== undefined);
        while (kept.length > 0) {
            const candidate = kept.join(" ");
            const live = this.#search(candidate, { ...options, limit: 1 });
            const { hits } = await live.read();
            await live.close();
            if (hits.length > 0) {
                return candidate === words.join(" ") ? undefined : candidate;
            }
            const last = kept.findLastIndex((word) => !DIGIT.test(word));
            kept = last === -1 ? [] : kept.toSpliced(last, 1);
        }

        // fall back to the server's search_document vocabulary when online
        if (this.#connections.connection.value.status === "online") {
            const request = SearchRequest.of(this.$scope, text, {
                ...options,
                limit: 1,
                typos: "correct",
            });
            const remote = await this.#remote.search(request);
            if (remote.isCorrected && remote.hits.length > 0) {
                return remote.text;
            }
        }

        return undefined;
    }

    /** Read a scope and the scopes above it, nearest first, from the replica's access rows. */
    async $chain(scope: string): Promise<readonly string[]> {
        return (await sync.Scope.chain(this.$database.snapshot(), scope)).map(
            (link) => link.object.id,
        );
    }

    /** Read the store's sync: its connection and the changes it pulls and pushes. */
    #readSync(): ObjectSync {
        // read the failing push, and the failing pulls of each scope
        const { id, failing: pushing } = this.#outbox;
        const unsaved = this.#outbox.unsaved();
        const failing = pushing.value;
        const pulls = Map.groupBy(
            this.$store.sink.failing.value.values(),
            ({ replica }) => replica.scope,
        );
        const pulling = [...pulls].map(([scope, failed]): [string, Record<string, Failure>] => [
            scope,
            Object.fromEntries(
                failed.map(({ replica, failure }) => [replica.publication, failure]),
            ),
        ]);

        return {
            connection: this.#connections.connection.value,
            pull: { failing: Object.fromEntries(pulling) },
            push: {
                waiting: unsaved === 0 ? {} : { [id]: unsaved },
                refusals: this.#outbox.refusals.value.map((refusal) => this.#title(refusal)),
                failing: failing === null ? null : this.#title(failing),
            },
        };
    }

    /** Title a refused or a failing change by its leading call, with the text it writes. */
    #title(refusal: sync.Refusal): ObjectRefusal {
        // find the leading call's type among the store's
        const call = present(refusal.calls[0], `the leading call of refusal '${refusal.id}'`);
        const type = this.$store.typeOf(call);
        const title =
            type?.hasMethod(call.method) === true
                ? type.message(call.method, "failure", type.amount(1))
                : t`Could not save a change`;

        // read the text of each call
        const texts = refusal.calls.flatMap((each) => this.#text(each));

        return { ...refusal, title, text: texts.filter((each) => each.trim() !== "").join("\n\n") };
    }

    /** Read the text a person wrote in a call, by its labeled fields, for them to copy. */
    #text({ input, ...call }: sync.Call): string[] {
        // read what an editor inserted as one text
        const edits = schema.array(TextEdit).safeParse(input["edits"]);
        if (edits.success) {
            const inserted = edits.data.map((edit) =>
                "insert" in edit && typeof edit.insert === "string" ? edit.insert : "",
            );

            return [inserted.join("")];
        }

        // read the text of one field, or of every text field given
        const replacements = schema.array(TextReplacement).safeParse(input["replacements"]);
        const text = replacements.success
            ? replacements.data.flatMap((replacement) => replacement.text)
            : input["text"];
        const named = input["field"];
        const isField = typeof named === "string" && text !== undefined;
        const values = isField ? { [named]: text } : input;
        const type = this.$store.typeOf(call);

        // read only the strings of a call of another edition
        const isCurrent =
            type?.hasMethod(call.method) === true &&
            type.inputEdition(call.method) === call.edition;

        return Object.entries(values).flatMap(([name, value]) => {
            // leave out identifiers and what no person reads
            const field = type?.fields[name];
            const valueType = field?.valueType;
            const isWritten =
                field?.label !== undefined &&
                valueType?.kind === "text" &&
                valueType.form !== "identifier";
            if (!isWritten || value === null || value === undefined) {
                return [];
            } else if (!isCurrent) {
                return typeof value === "string" ? [value] : [];
            }

            return [ValueType.text(valueType, value, SOURCE_LOCALIZATION)];
        });
    }

    /** Settle once the replica has the caller's access rows, or at once for local types. */
    get $ready(): Promise<void> {
        const isReplicating = this.$objects.value.some((type) => type.storage !== "local");

        return isReplicating ? this.#access() : Promise.resolve();
    }

    /** Report whether every watch of the replica decided a commit. */
    $isSettled(sequence: number): boolean {
        return this.#local.isSettled(sequence);
    }

    /** Listen to the replica's watches deciding each commit, until stopped. */
    $listen(listener: () => void): () => void {
        return this.#local.listen(listener);
    }

    /** Describe the client for inspection. */
    async $inspect(): Promise<ClientInspection> {
        // count rows per object type
        const rows: Record<string, number> = {};
        for (const object of this.$objects.value) {
            const [counted] = await this.$database.select({ rows: count() }).from(object.table);
            rows[object.name] = present(counted, `the count of ${object.name} rows`).rows;
        }

        // list the followed queries by name
        const followers = await this.$store.followers();
        const followed = followers.flatMap((each) =>
            each.queries.map((query) => ({
                name: Shape.named(query),
                follower: each.follower,
                expiresAt: each.expiresAt,
            })),
        );

        return {
            scope: this.$scope,
            rows,
            ...(this.$store.storage === undefined ? {} : { storage: this.$store.storage }),
            followed,
            replica: await this.$replica.inspect(this.$database),
            mutations: await this.$prediction.inspect(this.$database),
            feed: this.#local.inspect(),
        };
    }

    /** Wait for a mutation's results, none where they came before, failing with its rejection. */
    async $outcome(id: string): Promise<readonly unknown[] | undefined> {
        const results = await this.#outbox.outcome(id);

        return results === undefined ? undefined : CALL_RESULTS.parse(results);
    }

    /** Remove a refused or a failing change once its person dismisses it. */
    async $dismiss(id: string): Promise<void> {
        await this.#outbox.dismiss(id);
    }

    /** Push a failing change again at once, or a refused one as a new change. */
    async $retry(id: string): Promise<void> {
        await this.#outbox.retry(id, this.$party);
    }

    /** Follow a live union of several queries in one order and limit, with each entry's member. */
    $union<const Members extends Readonly<Record<string, ObjectQuery<readonly object[]>>>>(
        members: Members,
        options: UnionOptions<MemberItem<Members>>,
    ): Subscription<readonly UnionEntry<Members>[]> {
        // refuse members ordering or limiting themselves, and follow each in the union's order and limit
        for (const [name, member] of Object.entries(members)) {
            if (member.options.orderBy !== undefined || member.options.limit !== undefined) {
                throw new TypeError(`union member '${name}' cannot order or limit itself`);
            }
        }
        const orderBy = OrderBy.schema.parse(options.orderBy);
        const followed = Object.entries(members).map(([name, member]) => ({
            name,
            select: ObjectQuery.selecting(member.options, () => this.$objects.value),
            live: this.#followRows(
                member.object,
                { ...member.options, orderBy, limit: options.limit },
                options.source?.(member.object),
            ),
        }));
        const byName = new Map(followed.map((member) => [member.name, member]));
        const merge = (lists: readonly (readonly Item[])[]) => {
            // order the members' rows and select each row's item
            const items = new Map(lists.flatMap((list) => list.map((item) => [item.row, item])));
            const merged = Order.merge(
                Order.of(orderBy),
                zip(followed, lists).map(([{ name, live }, list]) => ({
                    name,
                    table: live.compile().table,
                    rows: list.map((item) => item.row),
                })),
                options.limit,
            );

            return merged.map(({ name, row }) => {
                const { select, live } = found(byName, name);

                return mapValues<
                    { readonly name: string; readonly row: FindResult },
                    UnionEntry<Members>
                >({ name, row: select(found(items, row), live.compile()) }, (value) => value);
            });
        };

        return Subscription.from<readonly UnionEntry<Members>[]>({
            // wait for the members only once asked, leaving no derived promise unobserved
            get ready() {
                return Promise.all(followed.map(({ live }) => live.ready)).then(() => {});
            },
            read: async () => merge(await Promise.all(followed.map(({ live }) => live.read()))),
            latest: () => undefined,
            watch: (signal) => {
                // yield an empty union once, at the latest commit's position
                if (followed.length === 0) {
                    return DeviceReplica.#nothing(this.$database);
                }

                // merge again only once a member's rows changed, at the earliest member's position
                let last:
                    | {
                          readonly lists: readonly (readonly Item[])[];
                          readonly value: UnionEntry<Members>[];
                      }
                    | undefined;

                return Observable.latest(
                    followed.map(({ live }) => Subscription.watch(live, signal)),
                    (watched) => {
                        // merge the members' lists unless each is the one merged last
                        const earlier = last;
                        const lists = watched.map(({ value }) => value);
                        const isSame =
                            earlier !== undefined &&
                            lists.every((list, index) => list === earlier.lists[index]);
                        const value = isSame ? earlier.value : merge(lists);
                        last = { lists, value };

                        // stand at the earliest member's position
                        const [first, ...rest] = watched.map(({ position }) => position);
                        const position = LogPosition.earliest(
                            present(first, "a member's position"),
                            ...rest,
                        );
                        const isComplete = watched.every((each) => each.isComplete);

                        return { value, position, isComplete };
                    },
                );
            },
            close: async () => {
                await Promise.all(followed.map(({ live }) => live.close()));
            },
        });
    }

    /** Yield an empty list once, at a database's latest commit's position. */
    static async *#nothing(
        database: DatabaseConnection,
    ): AsyncGenerator<QuerySnapshot<readonly never[]>> {
        yield { value: [], position: await database.log.position(), isComplete: true };
    }

    /** Watch a query's items through the local feed until aborted. */
    async *#watch(
        named: Promise<string>,
        compiler: QueryCompiler,
        extent: Extent,
        signal: AbortSignal,
    ): AsyncGenerator<{ readonly value: readonly Item[]; readonly position: LogPosition }> {
        // yield each change of the items
        yield* this.#current(compiler, signal, (current) =>
            this.#rescoped(
                named,
                compiler.compile(),
                extent,
                current,
                (name, read, audience, stop) => this.#local.watch(name, read, audience, stop),
            ),
        );
    }

    /** Read a follow, again with the home's rows where it took the created ones meanwhile. */
    static async #readComplete<Value>(
        followed: Pick<QueryFollow, "extent" | "complete" | "isPending">,
        read: () => Promise<Value>,
    ): Promise<Value> {
        // read what the device has of an incomplete query, or of objects its home has yet to take
        const isPending = await followed.isPending();
        if (isPending || followed.extent === "every") {
            const value = await read();
            if (!isPending || (await followed.isPending())) {
                return value;
            }
        }

        // read the home's rows once they are here
        await followed.complete;

        return await read();
    }

    /** Mark a watch's values complete once ready, skipping the incomplete pass if settled. */
    async *#complete<Value extends readonly unknown[]>(
        {
            digest,
            named,
            ready,
            complete,
            isPending,
        }: Pick<QueryFollow, "digest" | "named" | "ready" | "complete" | "isPending">,
        watch: (
            name: Promise<string>,
            extent: Extent,
            signal: AbortSignal,
        ) => AsyncGenerator<{ readonly value: Value; readonly position: LogPosition }>,
        signal: AbortSignal,
        attributes: Readonly<Record<string, string>>,
    ): AsyncGenerator<QuerySnapshot<Value>> {
        // track readiness and abort the incomplete watch as soon as the query settles
        let isSettled = false;
        const incomplete = new AbortController();
        const isReady = ready.then(
            () => {
                isSettled = true;

                return true;
            },
            () => {
                isSettled = true;

                return false;
            },
        );
        isReady
            .then(() => incomplete.abort())
            .catch((error: unknown) => globalThis.reportError(error));

        // read the rows the device has at once, skipping the incomplete pass where it has the query
        await digest;
        await Promise.resolve();
        if (!isSettled) {
            const halt = AbortSignal.any([signal, incomplete.signal]);
            try {
                for await (const snapshot of watch(digest, "every", halt)) {
                    yield { ...snapshot, isComplete: false };
                }
            } catch (error) {
                // leave the first watch once ready
                if (!incomplete.signal.aborted || signal.aborted) {
                    throw error;
                }
            }

            // end with the last rows once later types refuse the query
            if (!halt.aborted) {
                return;
            }
        }

        // fail with the query's refusal, logging it
        signal.throwIfAborted();
        if (!(await isReady)) {
            await ready.catch((error: unknown) => {
                // report a query that the page wrote wrong
                if (DatabaseError.is(error, "QUERY_INVALID")) {
                    this.#instruments.captureException(error, { attributes });
                }
                // log any other refusal
                else {
                    const message = error instanceof Error ? error.message : String(error);
                    this.#instruments.log.warn("destack.client.query.refused", {
                        ...attributes,
                        "error.message": message,
                    });
                }
                throw error;
            });
        }

        // show objects created here until their home takes them, then wait for its rows
        if (await isPending()) {
            for await (const snapshot of watch(named, "followed", signal)) {
                if (!(await isPending())) {
                    break;
                }
                yield { ...snapshot, isComplete: true };
            }
        }
        await abortable(complete, signal);

        // watch again from a read that has the query
        const head = await this.$database.log.position();
        let isFirst = true;
        for await (const snapshot of watch(named, "followed", signal)) {
            // log the first complete value's rows and where it was read
            if (isFirst) {
                isFirst = false;
                this.#instruments.log.info("destack.client.query.completed", {
                    ...attributes,
                    "destack.query.rows": snapshot.value.length,
                    "destack.query.sequence": snapshot.position.sequence,
                    "destack.query.ready.sequence": head.sequence,
                });
            }
            yield { ...snapshot, isComplete: true };
        }
    }

    /** Ask the scope's home for the caller it verified for this device, absent in an outage. */
    async #askCaller(): Promise<schema.Infer<typeof Caller.schema> | undefined> {
        try {
            const verified = await this.#remote.caller(this.$scope, this.#closing.signal);

            return Caller.schema.parse(verified);
        } catch (error) {
            if (!Failure.isOutage(Failure.of(error))) {
                throw error;
            }

            return undefined;
        }
    }

    /** Write the caller the scope's home verified. */
    async #writeCaller(caller: schema.Infer<typeof Caller.schema>): Promise<void> {
        await this.$database.transaction(async (transaction) => {
            await transaction
                .insert(replicaCaller)
                .values({ scope: this.$scope, caller })
                .onConflictDoUpdate({ target: replicaCaller.scope, set: { caller } });
        });
    }

    /** Wait until a verified caller is written, asking the home again after an outage. */
    async #requireCaller(): Promise<void> {
        // space the questions of an outage by the party
        const signal = this.#closing.signal;
        const { clock, network } = this.$environment;
        const losses = new Backoff(OUTAGE_RETRY, clock, network, (failures) =>
            RetryPolicy.draw(`${this.$party} caller ${failures}`),
        );

        // ask until the caller is written
        while (!signal.aborted) {
            // take a caller written before, as an offline start does
            const [recorded] = await this.$database
                .select()
                .from(replicaCaller)
                .where(eq(replicaCaller.scope, this.$scope));
            if (recorded !== undefined) {
                return;
            }

            // write the home's answer
            const { connection } = this.#remote;
            const caller = await this.#askCaller();
            if (caller !== undefined) {
                await this.#writeCaller(caller);
            }
            // wait before the next question to a home behind an online connection
            else if (connection.value.status === "online") {
                losses.fail();
                await losses.wait(signal);
            }
            // ask at once when the connection is back
            else {
                await connection.until((state) => state.status === "online", signal);
            }
        }
        signal.throwIfAborted();
    }

    /** Wait until the replica has the caller's access rows and the caller its home verified. */
    #access(): Promise<void> {
        // wait once for the recorded caller and the access rows
        if (this.#accessWait === undefined) {
            const isAccessed = async () =>
                (await this.$access.position(this.$database)) !== undefined;
            const accessed = (async () => {
                await this.#requireCaller();
                await this.$database.log.waitUntil(isAccessed, this.#closing.signal);
            })();
            this.#accessWait = accessed;

            // forget a failed wait, so the next check asks again
            accessed.catch(() => {
                this.#accessWait = undefined;
            });
        }

        return this.#accessWait;
    }

    /** Watch an aggregate query's groups through the local feed until aborted. */
    #watchResults(
        named: Promise<string>,
        compiler: QueryCompiler,
        extent: Extent,
        signal: AbortSignal,
    ): AsyncGenerator<{
        readonly value: readonly sync.AggregateGroup[];
        readonly position: LogPosition;
    }> {
        return this.#current(compiler, signal, (current) =>
            this.#rescoped(
                named,
                compiler.compile(),
                extent,
                current,
                (name, read, audience, stop) =>
                    this.#local.watchResults(name, read, audience, stop),
            ),
        );
    }

    /** Watch over the client's types, again over later ones, until they refuse the query. */
    async *#current<Result>(
        compiler: Pick<QueryCompiler, "isRefused">,
        signal: AbortSignal,
        watch: (signal: AbortSignal) => AsyncGenerator<Result>,
    ): AsyncGenerator<Result> {
        // watch again each time later types end the watch
        let replacing: AbortSignal;
        do {
            ({ replacing } = this.#local);
            try {
                yield* watch(AbortSignal.any([signal, replacing]));
            } catch (error) {
                if (signal.aborted || !replacing.aborted) {
                    throw error;
                }
            }
        } while (replacing.aborted && !signal.aborted && !compiler.isRefused());
        signal.throwIfAborted();
    }

    /** Watch a query over the scopes the replica reads, again each time its pages change them. */
    async *#rescoped<Result>(
        named: Promise<string>,
        query: sync.Query,
        extent: Extent,
        signal: AbortSignal,
        watch: (
            name: string,
            query: sync.Query,
            audience: dataflow.Audience,
            signal: AbortSignal,
        ) => AsyncGenerator<Result>,
    ): AsyncGenerator<Result> {
        // watch again each time the scopes change
        const name = await named;
        while (!signal.aborted) {
            // read the scopes the replica reads now, and the caller's access in them
            const scopes = await this.#replicaScopes();
            const read = await this.#read(query);
            const audience = await this.#audience(query, extent);

            // watch them until they change
            const rescoping = new AbortController();
            const stopped = AbortSignal.any([signal, rescoping.signal]);
            const isRescoped = async () => (await this.#replicaScopes()) !== scopes;
            const watching = new sync.ReplicaSet(this.$database)
                .waitMarked(isRescoped, stopped)
                .then(
                    () => rescoping.abort(),
                    () => rescoping.abort(),
                );
            try {
                yield* watch(name, read, audience, stopped);
            } catch (error) {
                // read again once rescoped
                if (error !== rescoping.signal.reason) {
                    throw error;
                }
            } finally {
                rescoping.abort();
                await watching;
            }
        }
        signal.throwIfAborted();
    }

    /** Read who a query reads for: everyone, or the caller by the permission the query names. */
    async #audience(query: sync.Query, extent: Extent): Promise<dataflow.Audience> {
        // show the orphans until the query is complete
        const audience = await this.#caller(query);
        if (extent === "every") {
            return audience;
        }

        // hide the orphans
        this.#local.declare([sync.replicaOrphan]);

        return new sync.ReplicaSet(this.$database).hideOrphans(audience);
    }

    /** Read the audience of a query over every row. */
    async #caller({ table, permission }: sync.Query): Promise<dataflow.Audience> {
        // show every row the device has, as the source sent only what the caller reads
        const { EVERYONE } = dataflow;
        const object = this.$objects.value.find((type) => type.table === table);
        if (permission === undefined || object === undefined) {
            return EVERYONE;
        }
        // show every local object, which only the device itself reads and writes
        else if (object.storage === "local") {
            return EVERYONE;
        }

        // follow the caller's access as the replica has it, again with its groups on each refresh
        const follow = async () => {
            await this.#access();
            const caller = await this.$store.callerContext(this.$scope, this.$database);

            return Follower.of(this.$store, this.$scope, caller, { storage: object.storage });
        };
        let follower = await follow();

        // read the changes of the caller's grants and groups too
        const watches = (tables?: ReadonlySet<Table>): dataflow.Watch[] => [
            ...follower.watches(tables),
            { table: accessGrant, scopes: "every" },
            { table: sync.replica, scopes: "every" },
        ];
        this.#local.declare(watches(new Set([table])).map((each) => each.table));

        // decide the named permission alone, on the scope's rows, as other scopes' homes decide theirs
        return {
            ...EVERYONE,
            get key() {
                return follower.key;
            },
            watches,
            candidates: async (of, extent, named, scopes) => {
                // match every related row
                if (named === undefined) {
                    return await EVERYONE.candidates(of, extent);
                }

                // match the rows of other scopes beside the scope's candidates
                const own = await follower.candidates(of, extent, named, scopes);
                const elsewhere = Condition.render({ scope: { ne: this.$scope } }, of);

                return extent === "all" || own === "all" ? own : sql`(${elsewhere} OR ${own})`;
            },
            visible: async (of, rows, position, named) => {
                // show every related row
                if (named === undefined) {
                    return EVERYONE.visible(of, rows, position);
                }

                // decide the scope's rows
                const own = rows.filter((row) => ObjectType.scopeOf(row) === this.$scope);
                const shown = await follower.visible(of, own, position, named);
                const refused = new Set(own.filter((_row, index) => !shown.has(index)));

                return new Set(rows.flatMap((row, index) => (refused.has(row) ? [] : [index])));
            },
            invalidates: (changes) => follower.invalidates(changes),
            until: () => follower.until(),
            refresh: async () => {
                follower = await follow();
            },
        };
    }

    /** Read the replica's chain and its source's replicas of other scopes, as one key. */
    async #replicaScopes(): Promise<string> {
        const chain = await this.$replica.chain(this.$database);
        const replicas = await this.$replica.replicas(this.$database);

        return canonicalize({ chain, replicas });
    }

    /** Read a durable query in the scopes the source reads it in, from the replica's chain. */
    async #read(query: sync.Query): Promise<sync.Query> {
        // keep queries of every scope, and of types that are not durable
        const object = this.$objects.value.find((type) => type.table === query.table);
        if (object?.storage !== "durable" || query.scopes === "every") {
            return query;
        }

        // read the scopes as the source does, so relations it measured keep their names
        // TODO #Incomplete: rows of a replica the source stops sending stay until evicted
        const chain = await this.$replica.chain(this.$database);
        const replicas = await this.$replica.replicas(this.$database);

        return sync.Node.widen({ ...query, scopes: object.readScopes(chain) }, replicas);
    }

    /** Read a query's items from the local replica, stepping its shared dataflow. */
    async #items(name: string, query: sync.Query, extent: Extent): Promise<readonly Item[]> {
        const [read, audience] = await Promise.all([
            this.#read(query),
            this.#audience(query, extent),
        ]);

        return await this.#local.read({ [name]: read }, audience, undefined, (flow) =>
            flow.read(name),
        );
    }

    /** Read an aggregate query's groups from the local replica, stepping its shared dataflow. */
    async #results(
        name: string,
        query: sync.Query,
        extent: Extent,
    ): Promise<readonly sync.AggregateGroup[]> {
        const [read, audience] = await Promise.all([
            this.#read(query),
            this.#audience(query, extent),
        ]);

        return await this.#local.read({ [name]: read }, audience, undefined, (flow) =>
            flow.results(name),
        );
    }

    /** Split a query by origin: its origin's query, and key lookups of other origins' rows. */
    #split(
        object: ObjectType,
        options: Omit<ObjectQueryInput, "object" | "package">,
    ): StorageQuery {
        // require conditions relating one storage
        const { with: included, extras, columns: _columns, ...query } = options;
        this.#requireOneOrigin(object, query.where ?? {}, extras ?? {});
        const lookups: Lookup[] = [];

        // take same-storage extras, and follow the rows other-storage extras measure by key
        const sameOrigin: Record<string, Expression> = {};
        const measured = new Set<string>();
        for (const [name, expression] of Object.entries(extras ?? {})) {
            const vias = [...Expression.lookups(expression), ...Expression.rollups(expression)].map(
                ({ via }) => via,
            );
            const foreign = vias.filter(
                (via) =>
                    this.#origin(this.#relations.related(object, via).object) !==
                    this.#origin(object),
            );
            if (foreign.length === 0) {
                sameOrigin[name] = expression;
            }
            for (const via of foreign.filter((entry) => !measured.has(entry))) {
                measured.add(via);
                lookups.push(this.#lookup(object, via, {}));
            }
        }

        // take same-storage relations, and look up other-storage ones by key
        const nested: Record<string, FindOptions> = {};
        const expanded = this.#relations.expand(object, included) ?? {};
        for (const [name, relation] of FindOptions.includes({ with: expanded })) {
            const joined = this.#relations.related(object, name);
            if (this.#origin(joined.object) === this.#origin(object)) {
                const child = this.#split(joined.object, relation);
                const { object: _object, package: _package, ...childOptions } = child.query;
                nested[name] = childOptions;
                lookups.push(
                    ...child.lookups.map((lookup) => ({ ...lookup, path: [name, ...lookup.path] })),
                );
            } else {
                const read: FindOptions = relation;
                const { orderBy: _orderBy, limit: _limit, ...rows } = read;
                lookups.push(this.#lookup(object, name, rows));
            }
        }

        return {
            object,
            query: ObjectQueryInput.parse({
                object: object.name,
                package: object.package.id,
                ...query,
                ...(Object.keys(sameOrigin).length === 0 ? {} : { extras: sameOrigin }),
                ...(Object.keys(nested).length === 0 ? {} : { with: nested }),
            }),
            lookups,
        };
    }

    /** Look up the rows of another origin a relation joins by key. */
    #lookup(object: ObjectType, relation: string, options: FindOptions): Lookup {
        const { object: target, relation: joined } = this.#relations.related(object, relation);
        if (joined.on.kind !== "key") {
            throw ObjectError.of(
                "RELATION_BY_KEY_INVALID",
                `relation '${relation}' of object ${object.name} is invalid: can only relate another origin by key`,
            );
        }

        return {
            path: [],
            column: joined.on.column,
            parent: joined.on.parent,
            ...(joined.where === undefined ? {} : { where: joined.where }),
            target: this.#split(target, options),
        };
    }

    /** Refuse conditions relating objects of another origin. */
    #requireOneOrigin(object: ObjectType, where: Condition, extras: Extras): void {
        // read the relations it follows, and those its computed values read
        const computed: Extras = { ...object.rollups, ...extras };
        const stored = object.table[TABLE].condition(where);
        const predicate = Condition.resolve(
            stored,
            Namespace.fields(object.table, { extras: computed }),
        );
        const compared = [...Predicate.fields(predicate)].flatMap((name) => {
            const expression = computed[name];

            return expression === undefined
                ? []
                : [...Expression.lookups(expression), ...Expression.rollups(expression)];
        });
        for (const { via } of [...Predicate.relations(predicate), ...compared]) {
            if (
                this.#origin(this.#relations.related(object, via).object) !== this.#origin(object)
            ) {
                throw ObjectError.of(
                    "RELATION_ACROSS_ORIGIN_INVALID",
                    `relation '${via}' of object ${object.name} is invalid: has another origin`,
                );
            }
        }
    }

    /** Read a storage query's name: its source's for one the source measures, else its digest. */
    async #name(split: StorageQuery, isMeasured: boolean): Promise<string> {
        // take the source's name of a query it measures
        if (isMeasured) {
            return Shape.named(split.query);
        }

        // else take the digest of a query the device measures
        return await DeviceReplica.#queryName(split.query, this.$environment.crypto);
    }

    /** Read the shape a storage query follows: a followed shape that contains it, else its own. */
    #shapeOf(split: StorageQuery): { readonly shape: Shape; readonly containment: Containment } {
        // follow a local query's own shape, which the device reads alone
        const scope = this.#readScope(split.object);
        const own = { scope, queries: [split.query] };
        if (!this.#isFollowed(split.object)) {
            return { shape: own, containment: "own" };
        }

        // take a followed shape of the scope that contains the query
        const followed = [...this.#subscriptions]
            .map(({ subscribed }) => subscribed.shape)
            .filter((shape) => shape.scope === scope);
        const container = followed.find(
            ({ queries: [query] }) =>
                query !== undefined && ObjectQueryInput.contains(query, split.query),
        );

        // contain it only where the source measures each of its relations for the container
        const measured =
            container === undefined ? undefined : new Set(this.#relationNames(container));
        const containment: Containment =
            measured === undefined
                ? "own"
                : this.#relationNames(own).every((name) => measured.has(name))
                  ? "contained"
                  : "relation";

        // log the decision, without values
        this.#instruments.log.debug("destack.query.containment", {
            "destack.query.containment": containment,
            "destack.query": maskQuery(split.query),
        });

        return { shape: containment === "contained" ? (container ?? own) : own, containment };
    }

    /** Report whether a query reads only rows of objects created here, which the home lacks. */
    async #isCreated(split: StorageQuery): Promise<boolean> {
        // leave a query through relations to its source, which measures them
        const { table, where } = this.#compile(split.query);
        const scope = this.#readScope(split.object);
        if (this.#relationNames({ scope, queries: [split.query] }).length > 0) {
            return false;
        }

        // read the values each of its rows has one of
        const stored = table[TABLE].condition(where ?? {});
        const predicate = Condition.resolve(stored, Namespace.fields(table));
        const required = DeviceReplica.#required(predicate).filter(
            ({ values }) => values.length > 0,
        );
        if (required.length === 0) {
            return false;
        }

        // look for them among the pending creations, except copies, whose rows the home adds
        const creations = await this.$prediction.creations(this.$database);
        const isNew = (value: unknown) =>
            creations.get(String(value))?.calls.every(({ input }) => !("template" in input)) ===
            true;

        return required.some(({ values }) => values.every(isNew));
    }

    /** List the values a predicate requires one of, by field. */
    static #required(
        predicate: Predicate,
    ): { readonly name: string; readonly values: readonly unknown[] }[] {
        // require each of several predicates
        if (predicate.kind === "all") {
            return predicate.predicates.flatMap((each) => DeviceReplica.#required(each));
        }
        // require one of some values
        else if (predicate.kind === "oneOf") {
            return [predicate];
        }
        // require one value
        else if (predicate.kind === "compare" && predicate.operator === "eq") {
            return [{ name: predicate.name, values: [predicate.value] }];
        }
        // leave out anything else
        else {
            return [];
        }
    }

    /** List the names of the relations a shape's query reads through, which its source measures. */
    #relationNames(shape: Shape): string[] {
        return shape.queries.flatMap((query) => {
            const compiled = this.#compile(query);

            return new sync.Node("", compiled, compiled.scopes)
                .nodes()
                .filter((node) => node.kind === "relation")
                .map((node) => node.name);
        });
    }

    /** Follow a storage query and the lookups its rows key. */
    #subscribe(
        split: StorageQuery,
        signal: AbortSignal,
        source: QuerySource = "home",
    ): StorageFollow {
        // name a query of the device's rows, or follow another through a shape that contains it
        const isFollowed = source === "home" && this.#isFollowed(split.object);
        const { shape, containment } = this.#shapeOf(split);
        const follower = `${CLIENT_FOLLOWER}${RequestId.create(this.$environment)}`;
        const followed = isFollowed ? this.$store.follow(follower, [shape]) : Promise.resolve();
        const created = followed.then(async () => isFollowed && (await this.#isCreated(split)));
        const named = created.then(async (isCreated) => {
            const isMeasured = isFollowed && containment !== "contained" && !isCreated;

            return await this.#name(split, isMeasured);
        });

        // read a query of the device's own rows at once, or wait until its replica follows it
        const replicated = named.then(async () => {
            if (isFollowed && !(await created)) {
                await Shape.ready(this.$database, shape, this.$objects.value, signal);
            }
        });

        // wait for the home's rows of objects created here too
        const complete = replicated.then(async () => {
            if (await created) {
                await Shape.ready(this.$database, shape, this.$objects.value, signal);
            }
        });

        // show created objects until their home takes them
        const isPending = async () => (await created) && (await this.#isCreated(split));

        // follow the lookups of the rows
        const lookups = new Map<Lookup, LookupSubscription>();
        if (split.lookups.length === 0) {
            const unfollow = async (ttl: Duration) => {
                if (isFollowed) {
                    await this.$store.unfollow(follower, [shape], ttl);
                }
            };

            return {
                shape,
                containment,
                named,
                ready: replicated,
                complete,
                isPending,
                done: named.then(() => {}),
                unfollow,
            };
        }

        // key lookups from the query's rows, ready once the replica and the first lookups are
        const compiler = this.#compiler(split.query);
        const { promise: ready, resolve: isReady } = Promise.withResolvers<void>();
        const signalReady = async () => {
            await replicated;
            await Promise.all([...lookups.values()].map((entry) => entry.subscribed.ready));
            isReady();
        };
        const done = this.#watchLookups(split, compiler, named, lookups, signal, signalReady);
        done.catch((error: unknown) => {
            // capture a failed lookup
            this.#instruments.captureException(error, { isEscaped: true });
        });

        return {
            shape,
            containment,
            named,
            ready: replicated.then(async () => await Promise.race([ready, done])),
            complete,
            isPending,
            done,
            unfollow: async (ttl: Duration) => {
                // unfollow the query's shape and its lookups'
                if (isFollowed) {
                    await this.$store.unfollow(follower, [shape], ttl);
                }
                for (const { subscribed } of lookups.values()) {
                    await subscribed.unfollow(ttl);
                }
            },
        };
    }

    /** Watch a query's rows and replace each lookup whose keys changed, until stopped. */
    async #watchLookups(
        split: StorageQuery,
        compiler: QueryCompiler,
        named: Promise<string>,
        lookups: Map<Lookup, LookupSubscription>,
        signal: AbortSignal,
        onReady: () => Promise<void>,
    ): Promise<void> {
        // watch the query's rows
        let isFirst = true;
        try {
            let last: readonly Item[] | undefined;
            for await (const { value: rows } of this.#watch(named, compiler, "every", signal)) {
                // replace each lookup whose keys changed, once the rows changed
                if (rows !== last) {
                    last = rows;
                    for (const lookup of split.lookups) {
                        await this.#replaceLookup(
                            lookup,
                            DeviceReplica.#keysOf(rows, lookup),
                            lookups,
                            signal,
                        );
                    }
                }

                // signal ready after the first lookups
                if (isFirst) {
                    isFirst = false;
                    await onReady();
                }
            }
        } catch (error) {
            // rethrow unless stopped
            if (!signal.aborted) {
                throw error;
            }
        } finally {
            // wait for the lookups to stop
            await Promise.all([...lookups.values()].map((entry) => entry.subscribed.done));
        }
    }

    /** Replace a lookup with changed keys: stop the subscription and subscribe the new keys. */
    async #replaceLookup(
        lookup: Lookup,
        keys: readonly Exclude<Scalar, null>[],
        lookups: Map<Lookup, LookupSubscription>,
        signal: AbortSignal,
    ): Promise<void> {
        // skip unchanged lookups
        const key = canonicalize(keys);
        const current = lookups.get(lookup);
        if (current?.keys === key) {
            return;
        }

        // stop the current lookup and unfollow its shape
        if (current !== undefined) {
            current.stop.abort();
            await Promise.allSettled([current.subscribed.done]);
            await current.subscribed.unfollow(QUERY_TTL);
            lookups.delete(lookup);
        }

        // subscribe the new keys
        if (keys.length > 0) {
            const stop = new AbortController();
            const subscribed = this.#subscribe(
                DeviceReplica.#keyedTarget(lookup, keys),
                AbortSignal.any([signal, stop.signal]),
            );
            lookups.set(lookup, { keys: key, subscribed, stop });
        }
    }

    /** Predict one call of a mutation as a step with its rows, changes and next position. */
    async $step(
        database: DatabaseConnection,
        object: ObjectType,
        name: string,
        input: sync.Call["input"],
        request: MutationRequest,
        isInverse = false,
        target?: Row,
    ): Promise<{
        readonly step: StoredStep;
        readonly nested: readonly StoredStep[];
        readonly result: unknown;
        readonly changes: readonly RowChange[];
        readonly position: number;
    }> {
        // prepare the method metadata and target identifier
        const method = object.method(name);
        const table = object.table[TABLE];
        const given = typeof input["id"] === "string" ? input["id"] : undefined;
        let before: Row | undefined;
        let result: unknown;
        let changes: readonly RowChange[] = [];
        let nested: readonly NestedCall[] = [];
        let { position } = request;

        // predict a conflict creation once and read its prior row from its changes or the log
        if (method.onConflict !== undefined) {
            const isLogged = !database.state.unlogged.has(table.sqlName);
            const start = isLogged
                ? (await database.log.readTransaction({ tables: [object.table] })).after
                : undefined;
            ({ result, changes, position, nested } = await this.#predictCall(
                database,
                object,
                name,
                input,
                request,
            ));
            const created = Method.resultId(result) ?? given;
            if (created !== undefined) {
                if (isLogged) {
                    const { changes: logged } = await database.log.readTransaction({
                        tables: [object.table],
                        ...(start === undefined ? {} : { after: start }),
                    });
                    const first = logged.find((change) => change.key["id"] === created);
                    before =
                        first === undefined
                            ? await this.$row(database, object, created)
                            : (Change.before(first) ?? undefined);
                } else {
                    const first = changes.find(
                        (change) =>
                            change.table[TABLE].sqlName === table.sqlName &&
                            (change.after?.["id"] === created || change.before?.["id"] === created),
                    );
                    before =
                        first === undefined
                            ? await this.$row(database, object, created)
                            : (first.before ?? undefined);
                }
            }
        }
        // read the target before predicting
        else {
            before =
                method.kind === "create" || given === undefined
                    ? undefined
                    : (target ?? (await this.$row(database, object, given)));
            const hasTarget = !Method.loads(method) || before !== undefined;
            if (!isInverse || hasTarget) {
                ({ result, changes, position, nested } = await this.#predictCall(
                    database,
                    object,
                    name,
                    input,
                    request,
                    before,
                ));
            }
        }

        // reuse a known row before querying
        const created = Method.resultId(result) ?? given;
        const returned =
            result === undefined || method.result !== "object"
                ? undefined
                : table.row(Row.parse(result));
        const written =
            returned === undefined && created !== undefined
                ? changes.findLast(
                      (change) =>
                          change.table === object.table &&
                          (change.after ?? change.before)?.["id"] === created,
                  )
                : undefined;

        // leave the row after open where only the home runs the method
        const isOpen = !method.isPredicted;
        const stored =
            returned !== undefined || created === undefined || isOpen
                ? undefined
                : written !== undefined
                  ? (written.after ?? undefined)
                  : before !== undefined && created === given
                    ? before
                    : await this.$row(database, object, created);

        // store the step and the steps of the calls it ran
        const step = StoredStep.of(
            object,
            name,
            input,
            { before, after: returned ?? stored },
            result,
        );
        const ran = nested.map(({ call, object: type, before: prior, after, result: answer }) =>
            StoredStep.of(type, call.method, call.input, { before: prior, after }, answer),
        );

        return {
            step,
            nested: ran,
            result: step.result,
            changes,
            position,
        };
    }

    /** Read an object's row as the client has it, absent when it has none. */
    async $row(
        database: DatabaseConnection,
        object: ObjectType,
        id: string,
    ): Promise<Row | undefined> {
        const table = object.table;
        const [row] = await database
            .select()
            .from(table)
            .where(eq(table[TABLE].column("id"), id));

        return row;
    }

    /** Wait until the home has the parent a call goes under, where this client just created it. */
    async #awaitParent(call: sync.Call): Promise<void> {
        // wait for nothing without a parent or a pending change
        const { data: parent } = ParentReference.safeParse(call.input["parent"]);
        if (parent === undefined || this.#outbox.waiting.value === 0) {
            return;
        }

        // wait until the creation leaves the outbox
        const creations = await this.$prediction.creations(this.$database);
        const creating = creations.get(parent.id);
        if (creating !== undefined) {
            await this.#outbox.left(creating.id, this.#closing.signal);
        }
    }

    /** Identify a new mutation of the client's own installation. */
    #identify(): MutationOptions {
        return { id: RequestId.create(this.$environment), actor: undefined };
    }

    /** Sign as an installation acting for the person, absent for the client's own. */
    #signer(actor: Subject | undefined): Signer | undefined {
        return actor && Signer.of(Caller.onBehalfOf(this.$caller, actor));
    }

    /** Send one ephemeral call as this client, or as an installation acting for the person. */
    async #send(call: sync.Call, home: string, actor: Subject | undefined): Promise<unknown> {
        // follow the creation of its parent, which the home refuses the call without
        await this.#awaitParent(call);

        // push only the call to its home, until the client closes
        const signer = this.#signer(actor);
        const { outcomes } = await this.#remote.push(
            home,
            {
                mutations: [{ id: RequestId.create(this.$environment), calls: [call] }],
                writerId: this.$writerId,
                chain: [],
                isQueued: false,
                ...(signer === undefined ? {} : { signer }),
            },
            this.#closing.signal,
        );

        // throw a failure or return the result
        const { outcome } = present(outcomes[0], "the pushed call's outcome");
        if (!("value" in outcome)) {
            throw Failure.error(outcome.error);
        }
        const [result] = CALL_RESULTS.parse(outcome.value);

        return result;
    }

    /** Send elevated calls to their home within a limit, answering their results. */
    async $sendElevated(
        calls: readonly sync.Call[],
        { id, actor, signal: stopping }: MutationOptions,
    ): Promise<readonly unknown[]> {
        // start the limit
        const { clock, network } = this.$environment;
        const home = this.#readHome(nth(calls, 0));
        const closing =
            stopping === undefined
                ? this.#closing.signal
                : AbortSignal.any([this.#closing.signal, stopping]);
        const deadline = Deadline.after(REQUEST_TIMEOUT_MILLISECONDS, clock, closing);
        const { signal } = deadline;

        // require a connection, which a page that just loaded opens first
        const { connection } = await this.$sync
            .until((state) => state.connection.status !== "connecting", signal)
            .catch(() => this.$sync.value);
        if (connection.status === "offline" || connection.status === "connecting") {
            const { object, name } = this.$method(nth(calls, 0));
            throw ObjectError.of(
                "CONNECTION_BLOCKED",
                `cannot '${name}' ${object.name}: the connection is ${connection.status}`,
            );
        }

        // follow the changes that wait for the same home
        await this.#outbox.drained(home, signal).catch((error: unknown) => {
            throw ObjectError.of(
                "CONNECTION_BLOCKED",
                `cannot send mutation '${id}': earlier changes wait for '${home}'`,
                { cause: error },
            );
        });

        // stop waiting at the end, and at the limit unless the home is connected
        const lost = new AbortController();
        const waiting = AbortSignal.any([closing, lost.signal]);
        const stop = () => {
            if (this.$sync.value.connection.status !== "online") {
                lost.abort(signal.reason);
            }
        };
        signal.addEventListener("abort", stop, { once: true });

        // send them under one identifier until the home answers, again after a lost connection
        const losses = new Backoff(OUTAGE_RETRY, clock, network, (failures) =>
            RetryPolicy.draw(`${id} ${failures}`),
        );
        let failure: unknown;
        while (deadline.remaining() > 0 && !signal.aborted) {
            try {
                const { results } = await ObjectRemote.mutate(
                    this.#remote,
                    home,
                    { id, calls: [...calls] },
                    this.#signer(actor),
                    waiting,
                );

                return results;
            } catch (error) {
                // fail with the home's refusal
                const refusal = Failure.of(error);
                if (!waiting.aborted && !Failure.isOutage(refusal)) {
                    throw error;
                }

                // wait to send them again
                failure = error;
                losses.fail();
                await losses.wait(signal).catch(() => {});
            }
        }

        // fail without an answer at the limit
        throw ObjectError.of(
            "OUTCOME_UNREACHABLE",
            `could not read the outcome of mutation '${id}'`,
            { cause: failure },
        );
    }

    /** Write one local call in the client's database, returning its result. */
    #write(object: ObjectType, name: string, call: sync.Call): Promise<unknown> {
        return this.$database.transaction(
            async (transaction) =>
                (
                    await this.#predictCall(transaction, object, name, object.upgrade(name, call), {
                        id: RequestId.create(this.$environment),
                        position: 0,
                    })
                ).result,
        );
    }

    /** Predict one call of a request in the node's store, with its changes and next position. */
    async #predictCall(
        database: DatabaseConnection,
        object: ObjectType,
        name: string,
        input: JsonObject,
        request: MutationRequest,
        target?: Row,
    ): Promise<{
        readonly result: unknown;
        readonly changes: readonly RowChange[];
        readonly position: number;
        readonly nested: readonly NestedCall[];
    }> {
        return this.#instruments.span(
            "destack.prediction.predict",
            { "destack.object.type": object.name, "destack.object.method": name },
            async () => {
                // predict the call over the replica
                const call = object.call(name, input);
                const targets =
                    target !== undefined && typeof target["id"] === "string"
                        ? new Map([[target["id"], target]])
                        : undefined;
                const { results, changes, position, nested } = await this.$store.predict(
                    database,
                    { id: request.id, calls: [call] },
                    await this.$store.callerContext(this.#readScope(object), database),
                    {
                        position: request.position,
                        ...(targets === undefined ? {} : { targets }),
                        ...(request.requests === undefined ? {} : { requests: request.requests }),
                    },
                );

                return { result: results[0], changes, position, nested };
            },
            { duration: false },
        );
    }

    /** Read an object type's scope here: the client's scope, or a local type's partition. */
    #readScope(object: ObjectType): string {
        // store replicated objects in the client's scope
        if (object.storage !== "local") {
            return this.$scope;
        }

        // store local objects in the partition of the principal their scope type stands for
        const type = present(object.scopes[0], `the scope type of local object ${object.name}`);
        const owner = this.#owners.find((subject) => type.policy.is(subject));
        if (owner === undefined) {
            throw new TypeError(`the client has no ${type.name} for local object ${object.name}`);
        }

        return owner.id;
    }

    /** Record a call in a scope, the type's scope by default, with identifiers for creations. */
    async #recordCall(
        object: ObjectType,
        name: string,
        input: JsonObject,
        version: Pick<sync.Call, "release" | "edition">,
        scope = this.#readScope(object),
    ): Promise<sync.Call> {
        // identify a creation and each item of a bulk creation, as the server does
        const { kind } = object.method(name);
        const environment = this.$environment;
        const generated =
            kind === "create" && input["id"] === undefined
                ? { id: await object.assignId(input, scope, environment) }
                : kind === "createMany"
                  ? {
                        items: await Promise.all(
                            BatchItem.array()
                                .parse(input["items"])
                                .map(async (item) => ({
                                    id: await object.assignId(item, scope, environment),
                                    ...item,
                                })),
                        ),
                    }
                  : {};

        // place the scope in the route field
        const scoped = object.scoped(name, scope);

        return { ...object.call(name, { ...input, ...generated, ...scoped }), ...version };
    }

    /** Read a call's scope and loaded target. */
    async #actingScope(
        database: DatabaseConnection,
        object: ObjectType,
        name: string,
        input: JsonObject,
    ): Promise<{ readonly scope: string; readonly target?: Row }> {
        // take the call's scope
        const field = object.route.field;
        const named = field === undefined ? undefined : input[field];
        if (typeof named === "string") {
            return { scope: named };
        }

        // take the scope of the target the replica has, such as an enclosing scope's propagated row
        const id = input["id"];
        const row =
            Method.loads(object.method(name)) && typeof id === "string"
                ? await this.$row(database, object, id)
                : undefined;

        return {
            scope: row === undefined ? this.$scope : ObjectKey.parse(row).scope,
            ...(row === undefined ? {} : { target: row }),
        };
    }

    /** Refuse a call whose home is not the home of the mutation's calls before it. */
    #requireOneHome(calls: readonly sync.Call[], call: sync.Call): void {
        // require one home for every call
        const home = this.#readHome(call);
        const [first] = calls;
        const before = first === undefined ? home : this.#readHome(first);
        if (home !== before) {
            throw ObjectError.of(
                "HOMES_INVALID",
                `mutation is invalid: a mutation must change rows of one home, but its calls change rows of '${before}' and '${home}'`,
            );
        }
    }

    /** Read the scope whose home runs a recorded call. */
    #readHome(call: sync.Call): string {
        const { object, name } = this.$method(call);

        return object.readScope(name, call.input);
    }

    /** Find the object type and method of a recorded call. */
    $method(call: Pick<sync.Call, "type" | "method">): {
        readonly object: ObjectType;
        readonly name: string;
        readonly method: Method;
    } {
        const object = ObjectType.find(this.$objects.value, call);
        if (!object) {
            throw new TypeError(`the client has no object ${call.type.type}`);
        }

        return { object, name: call.method, method: object.method(call.method) };
    }

    /** Read a publication's replica, refusing one the client lacks. */
    #replica(publication: ObjectPublication): dataflow.Replica {
        // read the publication's replica
        const replicas: Readonly<Record<ObjectPublication, dataflow.Replica | undefined>> = {
            [DURABLE_PUBLICATION]: this.$replica,
            [EPHEMERAL_PUBLICATION]: this.#ephemeral,
            [EXTERNAL_PUBLICATION]: this.#external,
        };
        const replica = replicas[publication];
        if (replica === undefined) {
            throw new TypeError(`the client has no replica of the '${publication}' publication`);
        }

        return replica;
    }

    /** Compile a query over the client's types, again only once later ones replace some of them. */
    #compiler(query: ObjectQueryInput): QueryCompiler {
        let last: { readonly replacing: AbortSignal; readonly compiled: Compilation } | undefined;
        const compile = () => {
            // compile again over later types
            const { replacing } = this.#local;
            if (last?.replacing !== replacing) {
                last = { replacing, compiled: this.#compilation(query) };
            }

            return last.compiled;
        };

        return {
            compile: () => present(compile().require()["query"], "the compiled query"),
            isRefused: () => compile().isRefused,
        };
    }

    /** Compile one object query of the scope its objects live in here, refusing an invalid one. */
    #compile(query: ObjectQueryInput): sync.Query {
        return present(this.#compilation(query).require()["query"], "the compiled query");
    }

    /** Compile one object query, or read its refusal. */
    #compilation(query: ObjectQueryInput): Compilation {
        // compile in the scope of the query's object type
        const object = this.$objects.value.find(
            (type) => type.name === query.object && type.package.id === query.package,
        );
        const chain = [this.#readScope(present(object, `the client's object ${query.object}`))];

        return this.#relations.queries({ query }, chain);
    }

    /** List an object type's routed methods of one mutability, refusing a type the client lacks. */
    #routed(object: ObjectType, mutates: boolean): Readonly<Record<string, Method>> {
        // require a known object type
        if (!this.$objects.value.some((type) => type.same(object))) {
            throw new TypeError(`object '${object.name}' unknown to the client`);
        }

        return Object.fromEntries(
            Object.entries(object.methods).filter(
                ([, method]) => method.mutates === mutates && Method.isRouted(method),
            ),
        );
    }

    /** Read the distinct keys of a lookup's parent rows, in their JSON form, sorted. */
    static #keysOf(rows: readonly Item[], lookup: Lookup): Exclude<Scalar, null>[] {
        // follow the include path
        let items: readonly Item[] = rows;
        for (const name of lookup.path) {
            items = items.flatMap((item) => present(item.with[name], `the ${name} include`));
        }

        // collect the distinct keys of the parent rows, in their JSON form
        const column = lookup.target.object.table[TABLE].column(lookup.column).definition;
        const keys = new Set<Exclude<Scalar, null>>();
        for (const item of items) {
            const value = item.row[lookup.parent];
            if (value === null || value === undefined) {
                continue;
            } else if (typeof value === "bigint") {
                keys.add(DeviceReplica.#scalarOf(column.toJson(value)));
            } else {
                keys.add(DeviceReplica.#scalarOf(column.toJson(DeviceReplica.#scalarOf(value))));
            }
        }

        return [...keys].toSorted((left, right) => String(left).localeCompare(String(right)));
    }

    /** Follow a query node up to its root. */
    static #rootOf(node: sync.Node): sync.Node {
        return node.parent === undefined ? node : DeviceReplica.#rootOf(node.parent);
    }

    /** Wait for nothing, until a reader waiting for events replaces it. */
    static #idle(): void {}

    /** Require a lookup key value to be a scalar, as key columns store them. */
    static #scalarOf(value: unknown): Exclude<Scalar, null> {
        if (typeof value === "string" || typeof value === "number" || typeof value === "boolean") {
            return value;
        }

        throw new TypeError(`a lookup key is '${typeof value}', not a scalar`);
    }

    /** Narrow a lookup's target query to the given keys. */
    static #keyedTarget(lookup: Lookup, keys: readonly Exclude<Scalar, null>[]): StorageQuery {
        const { where } = lookup.target.query;
        const conditions = [
            ...(where === undefined ? [] : [where]),
            lookup.target.object.table[TABLE].compare(lookup.column, { in: keys }),
            ...(lookup.where === undefined ? [] : [lookup.where]),
        ];

        return {
            ...lookup.target,
            query: { ...lookup.target.query, where: { AND: conditions } },
        };
    }

    /** Name a storage query by a prefix of its content's digest. */
    static async #queryName(query: ObjectQueryInput, crypto: DigestCrypto): Promise<string> {
        return (await Digest.json(query, crypto)).slice(0, QUERY_NAME_LENGTH);
    }

    /** Report whether the device measures a read itself: its name is a digest from `#queryName`. */
    static #isLocalRead(name: string): boolean {
        // tell the device's digests from the source's names, which end in their type after a colon
        return !name.includes(":");
    }
}

/** A refusal of a client's follow, which fails the queries open until the source refuses. */
class FollowRefusal {
    /** Rejects with the refusal once the source refuses the follow for good. */
    readonly failed: Promise<never>;
    /** Aborts the watches open until the refusal. */
    readonly #stopping = new AbortController();
    /** Reject the queries waiting until the refusal. */
    readonly #reject: (error: unknown) => void;
    /** The refusal, absent until the source refuses. */
    #refused: { readonly error: unknown } | undefined;

    /** Wait for a refusal, marked handled for queries nobody waits on. */
    constructor() {
        // reject once refused, marked handled
        const failed = Promise.withResolvers<never>();
        failed.promise.catch(() => {});
        this.failed = failed.promise;
        this.#reject = failed.reject;
    }

    /** Fail the queries open until now with an error, and return the refusal later ones wait on. */
    refuse(error: unknown): FollowRefusal {
        // fail the waiting queries and stop the open watches
        this.#refused = { error };
        this.#reject(error);
        this.#stopping.abort();

        return new FollowRefusal();
    }

    /** Yield a watch until aborted, ending once the replica closes and throwing a refusal. */
    async *watch<Value>(
        watch: (signal: AbortSignal) => AsyncGenerator<Value>,
        signal: AbortSignal,
        closing: AbortSignal,
    ): AsyncGenerator<Value> {
        const stopping = this.#stopping.signal;
        try {
            yield* watch(AbortSignal.any([signal, closing, stopping]));
        } catch (error) {
            // end once the replica closes, unless the caller stopped too
            if (error === closing.reason) {
                signal.throwIfAborted();

                return;
            }
            // rethrow every failure besides the refusal's stop
            else if (error !== stopping.reason) {
                throw error;
            }
        }
        if (this.#refused !== undefined) {
            throw this.#refused.error;
        }
    }
}

/** Where a client's tables' rows come from, and the replica of each publication. */
interface Routes {
    /** The origin of each table's rows: the device for local objects, else their publication. */
    readonly origins: ReadonlyMap<Table, ObjectPublication | typeof LOCAL_ORIGIN>;
    /** The replica of each publication the client replicates. */
    readonly upstreams: ReadonlyMap<ObjectPublication, dataflow.Upstream>;
}

/** A run's result as its queued mutation holds it, and whether it composed into the latest one. */
interface Queued<Value> {
    /** The run's predicted result. */
    readonly value: Value;
    /** Whether the calls composed into the latest mutation instead of a new one. */
    readonly isComposed: boolean;
    /** The home's results of calls sent at once, absent for queued ones. */
    readonly results?: readonly unknown[];
}

/** The query one storage follows, and the lookups its rows key. */
interface StorageQuery {
    /** The object type. */
    readonly object: ObjectType;
    /** The query its origin follows, without the includes of other origins. */
    readonly query: ObjectQueryInput;
    /** The lookups of other origins below the query's rows. */
    readonly lookups: readonly Lookup[];
}

/** Other-storage objects a storage query's rows include by key. */
interface Lookup {
    /** The include path to the rows with the keys. */
    readonly path: readonly string[];
    /** The looked-up objects' column with a key. */
    readonly column: string;
    /** The parent rows' column with the key. */
    readonly parent: string;
    /** The condition the join adds, such as an attachment's host type. */
    readonly where?: Condition;
    /** The looked-up objects' query, before keying. */
    readonly target: StorageQuery;
}

/** A query compiled over a client's types, again once a release replaces them. */
interface QueryCompiler {
    /** Compile the query over the client's types now. */
    readonly compile: () => sync.Query;
    /** Report whether the client's types now refuse the query. */
    readonly isRefused: () => boolean;
}

/** A query in its open form followed over the local replica until closed. */
interface QueryFollow extends QueryCompiler {
    /** How the query's storage shape relates to the followed shapes. */
    readonly containment: Containment;
    /** The digest the device names the query by, before its storage follows it. */
    readonly digest: Promise<string>;
    /** The name of the query its storage follows, once subscribed. */
    readonly named: Promise<string>;
    /** The rows to read now: every row until the query is complete. */
    readonly extent: Extent;
    /** Settles once the replica has the query. */
    readonly ready: Promise<void>;
    /** Settles once the query is complete: the home's rows are here, also of created objects. */
    readonly complete: Promise<void>;
    /** Report whether it reads only objects created here that the home has yet to take. */
    readonly isPending: () => Promise<boolean>;
    /** Stop following the query. */
    readonly close: () => Promise<void>;
}

/** How a followed shape contains a query: whole, refused by a relation, or not at all. */
type Containment = "contained" | "relation" | "own";

/** The rows to read: followed rows, or every row with the orphans. */
type Extent = "followed" | "every";

/** An open query with the storage it follows now. */
interface OpenFollow {
    /** The storage query the device follows. */
    subscribed: StorageFollow;
    /** Follow the query again over later types, then end what it followed before. */
    readonly refollow: () => Promise<void>;
}

/** A storage query followed until closed, with the lookups its rows keyed so far. */
interface StorageFollow {
    /** The shape it follows: its own, or a followed one that contains it. */
    readonly shape: Shape;
    /** How the shape relates to the followed shapes. */
    readonly containment: Containment;
    /** The name of the storage query, once subscribed. */
    readonly named: Promise<string>;
    /** Settles once the storage's replica has it and its first lookups are ready. */
    readonly ready: Promise<void>;
    /** Settles once the query is complete: the home's rows are here, also of created objects. */
    readonly complete: Promise<void>;
    /** Report whether it reads only objects created here that the home has yet to take. */
    readonly isPending: () => Promise<boolean>;
    /** Settles once the query stops, rejecting with a failed lookup. */
    readonly done: Promise<void>;
    /** Unfollow the query's and its lookups' shapes, kept followed for a time to live. */
    readonly unfollow: (ttl: Duration) => Promise<void>;
}

/** A lookup's subscription to the keys its rows had last. */
interface LookupSubscription {
    /** The canonical keys subscribed. */
    readonly keys: string;
    /** The subscription to the keyed objects. */
    readonly subscribed: StorageFollow;
    /** Stops the subscription. */
    readonly stop: AbortController;
}

/** Score a type's rows by the text columns a search reads, nothing without any. */
function relevanceOf(type: ObjectType, search: Search): Expression {
    // score text columns, leaving JSON values such as properties to match unscored
    const searched = type.table[TABLE].fullText?.properties ?? [];
    const columns =
        type.search?.text.filter(
            (name) => searched.includes(name) && type.fields[name]?.type !== "json",
        ) ?? [];

    return columns.length === 0 || search.isEmpty
        ? Expression.literal(0)
        : Expression.relevance(columns, search.words.join(" "));
}

/** Read when a type's rows last changed, never for those that do not tell. */
function changedOf(type: ObjectType): Expression {
    return Object.hasOwn(type.table[TABLE].columns, "updatedAt")
        ? Expression.column("updatedAt")
        : Expression.literal(0);
}

/** Cut the start of the first of an object's searched long texts with words. */
function startOf(type: ObjectType, row: JsonObject): TextSpan[] | undefined {
    for (const name of type.text.filter((each) => type.search?.text.includes(each) === true)) {
        const start = TextSpan.start(schema.array(TextSpan).parse(row[name] ?? []));
        if (start !== undefined) {
            return start;
        }
    }

    return undefined;
}

/** Merge local/predicted hits with server `search_document` hits, local winning on conflict. */
function mergeSearchResults(
    local: SearchResult,
    remote: SearchResult | undefined,
    options: SearchOptions,
): SearchResult {
    // return local results unchanged when no remote results exist
    if (remote === undefined) {
        return local;
    }

    // answer the local text where it finds something, taking the remote hits only for the same text
    const isLocal = local.hits.length > 0;
    const text = isLocal ? local.text : remote.text;
    const remoteHits = remote.text === text ? remote.hits : [];

    // deduplicate by object reference key, keeping local/predicted rows first
    const byReference = new Map<string, Hit>();
    for (const hit of local.hits) {
        byReference.set(sync.ObjectReference.key(hit.reference), hit);
    }
    for (const hit of remoteHits) {
        const key = sync.ObjectReference.key(hit.reference);
        const own = byReference.get(key);

        // add a hit only the server finds
        if (own === undefined) {
            byReference.set(key, hit);
        }
        // rank the device's row as the server does, among all objects
        else {
            const excerpt = own.excerpt ?? hit.excerpt;
            byReference.set(key, {
                ...own,
                relevance: hit.relevance,
                ...(excerpt === undefined ? {} : { excerpt }),
            });
        }
    }

    // order them as the search does
    const merged = [...byReference.values()]
        .toSorted((one, other) => SearchOptions.compare(options, one, other))
        .slice(0, options.limit);

    // count by the server's whole index for its text, else by the device's own matches
    const counted = remote.text === text ? remote.facets : undefined;
    const facets: Record<string, Record<string, number>> | undefined = structuredClone(
        counted ?? local.facets,
    );

    // count what only the device finds, once the server listed all it has
    if (counted !== undefined && facets !== undefined && remote.hits.length < options.limit) {
        const listed = new Set(remote.hits.map((hit) => sync.ObjectReference.key(hit.reference)));
        for (const { reference } of local.hits) {
            if (!listed.has(sync.ObjectReference.key(reference))) {
                const { type, packageId } = reference;
                SearchIndex.tally(facets, { type, packageId, creator: null, facets: {} });
            }
        }
    }

    return {
        text,
        isCorrected: isLocal ? local.isCorrected : remote.isCorrected,
        hits: merged,
        ...(facets === undefined ? {} : { facets }),
    };
}

/** Write a query for telemetry: its type and its filter without values. */
function maskQuery({ object, where }: ObjectQueryInput): string {
    return `${object} ${Condition.mask(where ?? {})}`;
}
