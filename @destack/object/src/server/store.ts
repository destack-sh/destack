import { Failure } from "@destack/error";
import { Follower, type Moment } from "./follower.ts";
import { FormerKey } from "../object/former.ts";
import { Numbered } from "../trait/numbered.ts";
import { type Health, STARTING_RETRY_MILLISECONDS } from "./health.ts";
import { Casing } from "../object/name.ts";
import { RelationGraph } from "../query/query.ts";
import { CLIENT_HEAD_HEADER, ROUTE_HEADER } from "../workload/start.ts";
import type { BlobStorage } from "@destack/resource";
import { ObjectError, refuseInput } from "../error/error.ts";
import { CallError } from "../error/call.ts";
import { type graph, Kind, PackageVersion, type PackageId } from "@destack/package";
import {
    type BuildReader,
    BuildManifest,
    ViewDescription,
    ViewPath,
    ViewRoute,
    ViewRoutePriority,
} from "@destack/package/manifest";
import { type Location, ViewPage } from "../address/address.ts";
import type { EventStore } from "@destack/event/store";
import {
    AccessContext,
    Attribution,
    PermissionReference,
    Policy,
    Caller,
    Grant,
    CONTAINED,
    principal,
    universe,
    decisionTables,
    type TableMapping,
    Manager,
    type Explanation,
    accessRelationship,
    accessRole,
    Relationship,
    Role,
} from "@destack/access";
// NOTE #Cleanup: fold object's Authorization into access's, or name it for what it adds, to drop this import
import * as accessControl from "@destack/access";
import { Authorizer, type ChainOptions } from "@destack/access/authorizer";
import {
    ObjectReference,
    ObjectTypeReference,
    Scope,
    Subject,
    RequestId,
    type Watermark,
} from "@destack/sync";
import {
    and,
    DatabaseError,
    eq,
    inArray,
    isNull,
    Key,
    type Select,
    type SQL,
    Row,
    TABLE,
    Table,
    Change,
    LogPosition,
    defineDatabase,
} from "@destack/db";
import { STORE_MACHINE_TABLES, tablesOf } from "../stack/db.ts";
import objectPackage from "../package.ts";
import {
    type Alarm,
    BlobStore,
    ControlLoop,
    type ControllerSet,
    type Controller,
    type DatabaseConnection,
    ReadSet,
    type Reconciliation,
    type RowChange,
    type Snapshot,
    type BatchWriter,
    Transaction,
} from "@destack/db/database";
import { objectReveal } from "../audit/reveal.ts";
import { Replay } from "../audit/replay.ts";
import {
    AuditRecorder,
    type AuditOrigin,
    type AuditRecorderOptions,
    type CallRequest,
} from "../audit/recorder.ts";
import { Journal, type JournalRecord, type RequestIdentity } from "../audit/journal.ts";
import type { CallKey } from "../audit/key.ts";
import {
    canonicalize,
    Digest,
    Duration,
    Identifier,
    isSameList,
    type JsonObject,
    JsonValue,
    nth,
    Ordinal,
    present,
    schema,
    zip,
    Version,
} from "@destack/schema";
import type { ServerContext } from "../workload/workload.ts";
import {
    Deadline,
    Once,
    TaskGroup,
    abortable,
    copyRequest,
    waitAborted,
    SpanPath,
    Telemetry,
    type Clock,
    type Environment,
} from "@destack/environment";
import { implement, type Router } from "./handler.ts";
import type { ServerAccess, RequestContext } from "./context.ts";
import type { PackageHandler } from "./http.ts";
import type { ProcedureContext } from "./procedure.ts";
import { ObjectStorePath } from "../declare/store.ts";
import { type MountDeclaration, Package } from "../declare/package.ts";
import type { ProcedureRouter } from "../procedure/index.ts";
import { traceCalls } from "../procedure/telemetry.ts";
import { Bookmark } from "../procedure/bookmark.ts";
import * as sync from "@destack/sync";
import * as dataflow from "@destack/sync/dataflow";
import { Shape, type RowBinding, type RowShape } from "../replica/shape.ts";
import { shapeFollower, STORE_FOLLOWER } from "../replica/follower.ts";
import { replicaRequest } from "../replica/request.ts";
import { replicaCaller } from "../replica/caller.ts";
import {
    ACCESS_PUBLICATION,
    DURABLE_PUBLICATION,
    DurableParameters,
    WriterId,
    objectStoreProcedures,
    type PushResult,
    type ApplyResult,
    type ObjectStoreProcedures,
    type StoreDescription,
    ObjectTypeEntry,
    ObjectQueryInput,
    type CheckRequest,
    type ObjectTypeRequest,
    VersionId,
} from "../replica/replica.ts";
import { Branch, type BranchEntry, type BranchType } from "../branch/index.ts";
import {
    MethodCall,
    type QueryHome,
    type RecordTimes,
    RowRevision,
    type ResultsOf,
    type Run,
} from "../method/call.ts";
import { CallSite } from "../method/site.ts";
import { Limits } from "../method/limits.ts";
import { StoredStep } from "../method/step.ts";
import { Method } from "../method/method.ts";
import { LIST_METHOD, type ObjectStorage, ObjectType } from "../object/object.ts";
import { EVERY_SCOPE } from "../method/kind.ts";
import { ObjectTypePool, ObjectDescription, type KnownDeclaration } from "../object/description.ts";
import { ObjectController, type ObjectControllerSet } from "../object/controller.ts";
import { Chunk } from "../text/chunk.ts";
import { Merge } from "../trait/mergeable.ts";
import { type SearchOptions, SearchRequest, type SearchResult } from "../client/search.ts";
import { type ObjectListing, SearchIndex } from "../search/index.ts";
import { CHUNKS, textChunkTable } from "../text/table.ts";
import { Authorization } from "./authorization.ts";
import { Reservation } from "../claim/reservation.ts";
import type { UniverseDirectory } from "./directory.ts";
import { Published } from "../trait/published.ts";
import { EphemeralStorage } from "./ephemeral.ts";
import { ExternalStorage } from "./external.ts";
import { ObjectSource } from "./source.ts";
import { ObjectSink } from "./sink.ts";
import {
    Catalog,
    type CatalogOptions,
    type CatalogExclusion,
    type ObjectTypeImplementation,
    type ObjectTypeIndex,
} from "./catalog.ts";
import type { ResourceControllerOptions } from "./provisioned.ts";
import { ObjectConnectionState, ObjectRemote, Signer } from "../replica/remote.ts";
import { Observable } from "../client/observable.ts";
import { Outbox, type OutboxOptions } from "./outbox.ts";
import { ACTION_KIND, PackageDescription } from "../declare/description.ts";
import { TrackedHistory } from "./tracked.ts";
import type { RevisionShare, ShareRole } from "../history/line.ts";
import { Settlement } from "./settlement.ts";
import { TelemetryScope } from "@destack/telemetry";
import type { Execution } from "../method/execution.ts";
import { type ObjectHandlerClient, ObjectHandlerHost } from "../handler/client.ts";
import type { MountFetch, ObjectPackage, PackageSource } from "./implementation.ts";
import * as lists from "../query/list.ts";
import { ObjectFile } from "../file/file.ts";
import { ObjectFileServer } from "../file/server.ts";
import { HmacKey } from "../webhook/hmac.ts";
import { RelationName } from "../query/name.ts";

/** The RPC system of an in-process follower's calls, as `rpc.system.name` reports it. */
const PROCESS_SYSTEM = "destack.process";

/** The prefix of the positions of the store loop's sets in the log. */
const POSITION_PREFIX = "controller:";

/** A row read by its identifier alone. */
const Identified = schema.looseObject({ id: schema.string() });

/** The input of a procedure call, by field. */
const PROCEDURE_INPUT = schema.record(schema.string(), schema.unknown());

/** The identifier of a row a method returns. */
const IDENTIFIER = schema.string();

/** The page of a list method: its rows, each with its included relations nested in it. */
const LISTED_PAGE = schema.looseObject({ items: schema.array(Row) });

/** Why a store compiles its catalog: on opening, on serving other servers, or on new policies. */
type CatalogCause = "open" | "apply" | "establish";

/** What a listed page includes: the related records, and each object's relations. */
type ListIncluded = {
    readonly records: Record<string, JsonObject>;
    readonly relations: Record<string, Record<string, null | string | readonly string[]>>;
};

/** When a caller asks again after a replica missed its watermark: 1 s, about a follow's round. */
const REPLICA_RETRY_MILLISECONDS = 1000;

/** How long a store waits for a key it acquires to replicate: 5 s, above sub-second replica lag. */
const ACQUIRE_MILLISECONDS = 5000;

/** How long an edit time stands while related objects change: a minute, the finest time shown. */
const STAMP_MILLISECONDS = 60_000;

/** The columns recording who edited a row last, and when. */
const RowStamp = schema.looseObject({
    /** The time of the last edit in UTC epoch milliseconds. */
    updatedAt: schema.number(),
    /** The identifier of who made it, absent where the table records no author. */
    updatedById: schema.string().nullable().exactOptional(),
});

/** A call a predicted call ran, with its rows and result. */
export interface NestedCall {
    /** The nested call. */
    readonly call: sync.Call;
    /** The object type it acted on. */
    readonly object: ObjectType;
    /** Its target's row before it ran, absent for a call on its scope. */
    readonly before: Row | undefined;
    /** The row an object method returned, absent for another result. */
    readonly after: Row | undefined;
    /** What it returned. */
    readonly result: unknown;
}

/** A database's replica: its subscription, and the scope whose publisher streams it. */
export interface SubscriberEntry {
    /** The subscription following the replica. */
    readonly subscription: sync.SubscriptionRecord;
    /** The scope whose publisher streams the replica's pages, one step closer to its rows' home. */
    readonly home: string;
}

/** The subscriptions a database follows for its replicas, each through its home's remote. */
export interface Subscriber {
    /** List the subscriptions of the chains and shapes, rereading rows a change touched. */
    readonly subscriptions: (
        view: Snapshot,
        changes?: readonly Change[],
    ) => Promise<readonly SubscriberEntry[]>;
    /** Open a home's publisher, absent in a root store. */
    readonly publisher?: (home: string) => sync.Publisher;
    /** The remote taking the store's changes to replicated rows, absent for none. */
    readonly remote: ObjectRemote | undefined;
}

/** Where a watermark's history is in a store: the local log, a lost one, its replicas, or none. */
export type WatermarkHistory =
    | {
          /** The store's log in its current epoch. */
          readonly kind: "local";
      }
    | {
          /** An earlier epoch of the store's log, or another log of a scope homed here. */
          readonly kind: "stale";
      }
    | {
          /** Replicas including or reading the scope. */
          readonly kind: "replicated";
          /** The replicas including the scope's rows. */
          readonly including: readonly { readonly name: string; readonly scope: string }[];
          /** The followed replicas of the scope or reading it. */
          readonly followed: readonly sync.SubscriptionRecord[];
      }
    | {
          /** No home or replica of the scope here. */
          readonly kind: "unknown";
      };

/** The shape one source row follows, with what reading it read. */
interface RowEntry {
    /** The shape, absent for a row following none. */
    readonly shape: Shape | undefined;
    /** What reading the shape read. */
    readonly reads: ReadSet;
}

/** A row shape's last listing: its binding, what binding read, and each row's entry. */
interface RowListing {
    /** The row shape bound to the listing's parameters. */
    readonly binding: RowBinding;
    /** What reading the parameters read. */
    readonly reads: ReadSet;
    /** What scanning the source table read. */
    readonly scan: ReadSet;
    /** Each source row's entry, by key name. */
    readonly rows: ReadonlyMap<string, RowEntry>;
}

/** A call's prepared external work: the keyed call, parsed value and settlement, if any. */
type Prepared =
    | {
          readonly context: MethodCall;
          readonly value: unknown;
          readonly settlement: string | undefined;
      }
    | undefined;

/** A resolved call with the author it runs as and the calls its expansion ran before it. */
type Expansion = ReturnType<typeof ObjectType.resolve> & {
    /** The principal and actors the call records as its caller, the caller's when absent. */
    readonly as?: Pick<Caller, "subject" | "actors">;
    /** The calls the method's expansion ran before it. */
    readonly expansion?: readonly BranchEntry[];
};

/** A durable mutation as the journal executes it. */
type MutationRun = {
    /** The mutation's identifier. */
    readonly id: string;
    /** The scope the calls act in. */
    readonly scope: string;
    /** The caller the mutation runs as. */
    readonly caller: AccessContext;
    /** The code making the calls for a principal's code, such as a controller's name. */
    readonly component?: string;
    /** The declaration the calls write for, if any. */
    readonly manager?: Manager;
    /** Who the changes are recorded as, the caller when absent. */
    readonly author?: Subject;
    /** When the changes happened, the time of the call when absent. */
    readonly times?: RecordTimes;
    /** Whether the calls waited in a device's queue. */
    readonly isQueued: boolean;
    /** The watermarks the calls' request observes. */
    readonly observed?: Bookmark;
    /** The watermarks the calls follow. */
    readonly after: readonly Watermark[];
    /** The expanded calls, in order. */
    readonly calls: readonly Expansion[];
    /** The prepared external work, by call. */
    readonly prepared: readonly Prepared[];
    /** The caller, scope and request identifier the journal keys the mutation by. */
    readonly request: RequestIdentity & { readonly caller: string };
    /** The digest of the mutation's redacted calls. */
    readonly fingerprint: string;
    /** Each call's input as its record stores it. */
    readonly redacted: readonly JsonObject[];
};

/** How an authorization binds its caller beyond its scope. */
export interface AuthorizeOptions {
    /** Whether the caller reads or writes, reads when absent. */
    readonly mode?: "read" | "write";
    /** Whether a call that the store answers makes it, as a rehearsal of a person's calls does. */
    readonly isNested?: boolean;
    /** The request grants bound to one request match. */
    readonly request?: string;
    /** The scopes the caller lives inside, those its principal's row places it in when absent. */
    readonly within?: readonly ObjectReference[];
    /** The time of the work the access is decided for, the store's clock when absent. */
    readonly now?: number;
    /** The signal that stops a wait for stale access replicas. */
    readonly signal?: AbortSignal;
    /** The position of the log whose access decides, the transaction's when absent. */
    readonly at?: LogPosition;
}

/** How a store authorizes a caller for work it serves, beyond its authorization. */
export interface AuthorizeHereOptions extends Omit<AuthorizeOptions, "within"> {
    /** The authorized calls by type and method, whose types with an owner need no visible scope. */
    readonly calls?: readonly { readonly object: ObjectType; readonly name: string }[];
}

/** How a query runs beyond its caller. */
export interface QueryOptions {
    /** The running mutation to read within, seeing its writes, if any. */
    readonly transaction?: Transaction;
    /** The home to ask outside a transaction, if any. */
    readonly home?: QueryHome;
}

/** How a mutation runs beyond its caller. */
export interface MutateOptions {
    /** The running mutation to join without external work, which its owner commits, if any. */
    readonly transaction?: Transaction;
    /** The client instance writing ephemeral objects. */
    readonly writerId?: string;
    /** The code making the calls for a principal's code, such as a controller's name. */
    readonly component?: string;
    /** The scope of the calls without one. */
    readonly scope?: string;
    /** Where the calls are made, the caller's site when absent, such as the store's steps. */
    readonly site?: CallSite;
    /** The declaration the calls write for, which manages the records they create, if any. */
    readonly manager?: Manager;
    /** Who the changes are recorded as, such as a source's app, the caller when absent. */
    readonly author?: Subject;
    /** When the changes happened, the time of the call when absent. */
    readonly times?: RecordTimes;
    /** The watermarks the calls' request observes. */
    readonly observed?: Bookmark;
    /** Take the names of the tables the calls wrote, once committed here for the first time. */
    readonly written?: (tables: readonly string[]) => void;
    /** Take the position of the submitted call that failed, before the mutation throws. */
    readonly failed?: (position: number) => void;
    /** The watermarks the calls follow. */
    readonly after?: readonly Watermark[];
    /** The signal stopping the mutation's waits, such as a controller pass's. */
    readonly signal?: AbortSignal;
    /** Whether the calls waited in a device's queue, which sends no elevated ones. */
    readonly isQueued?: boolean;
}

/** The journal's progress through a mutation: the running call. */
type MutationProgress = {
    /** The position of the call running now, absent before and after the calls. */
    running: number | undefined;
};

/** How one call runs within its mutation. */
type CallOptions = {
    /** The call's prepared external work. */
    readonly prepared?: Prepared;
    /** The client instance writing ephemeral objects. */
    readonly writerId?: string;
    /** The request a durable mutation replays under. */
    readonly requestId?: string;
    /** The principal and actors the call records as its caller, the authorization's when absent. */
    readonly as?: Pick<Caller, "subject" | "actors">;
    /** The calls the method's expansion ran before it. */
    readonly expansion?: readonly BranchEntry[];
    /** The request the call belongs to. */
    readonly request?: CallRequest;
    /** The code making the call for a principal's code, such as a controller's name. */
    readonly component?: string;
    /** The declaration the call writes for, if any. */
    readonly manager?: Manager;
    /** Who the changes are recorded as, the caller when absent. */
    readonly author?: Subject;
    /** When the changes happened, the time of the call when absent. */
    readonly times?: RecordTimes;
    /** Whether the call waited in a device's queue. */
    readonly isQueued?: boolean;
    /** The call running this one inside its transaction, absent for a call sent to the store. */
    readonly parentId?: Identifier<"call">;
    /** The steps of the request's mutating calls, in start order. */
    readonly steps?: StoredStep[];
};

/** A store's chain not known yet, such as a placed space's before its placement arrives. */
export interface PendingChain {
    /** The chain's place, which a later view decides. */
    readonly kind: "pending";
}

/** The options of an object store: its package sources over one database, and its call log. */
export type ObjectStoreOptions = Omit<
    StoreComposition,
    | "objects"
    | "replicas"
    | "installed"
    | "external"
    | "provisioned"
    | "principal"
    | "database"
    | "blobs"
> &
    CallLog & {
        /** The package sources, the first one running the store's controllers. */
        readonly servers: readonly PackageSource[];
        /** The handler clients of the installations whose packages run here without a workload. */
        readonly handlerClients?: readonly ObjectHandlerClient[];
        /** Open a package's release a scope runs, or a given version, absent for none. */
        readonly release?: ObjectStore["release"];
        /** The machine running the servers' provisioned resources, which providers require. */
        readonly machine?: Identifier<"machine">;
    } & (
        | {
              /** The principal the store's work runs as. */
              readonly principal: Subject;
              /** No installation: the store runs as the given principal. */
              readonly server?: never;
          }
        | {
              /** The installation the store serves as, running its work and replicas. */
              readonly server: ServerContext;
              /** No principal: the store runs as the installation. */
              readonly principal?: never;
          }
    );

/** The options of a store in memory: each form of a store's, with a principal. */
export type MemoryStoreOptions = ObjectStoreOptions & { readonly principal: Subject };

/** How a store records calls: journaled in its event log over its blobs, else not at all. */
export type CallLog =
    | {
          /** The journal's key for fingerprinting sensitive call inputs. */
          readonly callKey: CallKey;
          /** The event log of the store, over its blobs and database. */
          readonly events: EventStore;
          /** The event log's blobs. */
          readonly blobs?: never;
      }
    | {
          /** No journal: the store serves no methods. */
          readonly callKey?: never;
          /** No event log: the store records no calls and no events. */
          readonly events?: never;
          /** The blobs over the store's database. */
          readonly blobs: BlobStore;
      };

/** An object store's objects over one database and its adjacent stores, as composed. */
interface StoreComposition {
    /** The object types served. */
    readonly objects: readonly ObjectType[];
    /** The types whose queries run over rows replicated here, never followed nor changed here. */
    readonly replicas?: readonly ObjectType[];
    /** Further policies and table mappings to authorize. */
    readonly policies?: readonly (Policy | ObjectType | TableMapping)[];
    /** The built-in types the host knows beside those it serves, which installations refer to. */
    readonly known?: readonly ObjectType[];
    /** The database with the objects. */
    readonly database: DatabaseConnection;
    /** The storage of the partition's blobs, which its rows' blob columns keep alive. */
    readonly blobs: BlobStorage;
    /** The principal of the store's work: controllers, settlements and in-process changes. */
    readonly principal: Subject;
    /** The partitions the store serves, its own first: its installation's, else its scope. */
    readonly partitions?: readonly string[];
    /** The package recording the calls. */
    readonly origin: Omit<AuditOrigin, "scope">;
    /** What the process's jobs read beyond the database, such as its linked releases. */
    readonly configuration?: JsonValue;
    /** The universe's directory the store claims names and lists public objects in. */
    readonly directory?: UniverseDirectory;
    /** The installations serving objects and their implementing packages, by type key. */
    readonly installed?: ReadonlyMap<string, ObjectTypeImplementation>;
    /** The memory store with the served ephemeral objects. */
    readonly ephemeral?: EphemeralStorage;
    /** Open a principal's live link for one of its streams, answering its close. */
    readonly connect?: (subject: Subject) => Promise<() => Promise<void>>;
    /** Refuse a caller whose reads or writes the store does not answer now, absent for none. */
    readonly refuse?: (caller: AccessContext, mode: "read" | "write") => Error | undefined;
    /** Wait until the store refuses nobody, before which it indexes nothing. */
    readonly awaitOpen?: () => Promise<void>;
    /** Verify a principal acting as a user or an agent it may impersonate, at the universe. */
    readonly impersonate?: (acting: Subject, subject: Subject) => Promise<Caller>;
    /** Report whether a caller's installation answers approvals for its person, absent for none. */
    readonly canApprove?: (caller: AccessContext) => Promise<boolean>;
    /** The files with the served external objects, each storing some of their types. */
    readonly external?: readonly ExternalStorage[];
    /** Read how the store has its scope's chain: home, follower, pending, or absent with none. */
    readonly chain: (view: Snapshot) => Promise<ChainOptions | PendingChain | undefined>;
    /** Open the publisher toward a followed scope's home. */
    readonly publisher?: (home: string) => sync.Publisher;
    /** The followed installation's remote, taking changes to replicated rows. */
    readonly remote?: ObjectRemote;
    /** The outbox pushing writes of rows homed elsewhere as the node: one person's device alone. */
    readonly outbox?: OutboxOptions;
    /** The device the store runs on, partitioning device-scoped local objects. */
    readonly device?: Subject;
    /** The most replicated rows, absent to delete the rows of closed queries. */
    readonly storage?: { readonly rows: number };
    /** How often merged changes arrive, such as for a background tab. */
    readonly refresh?: { readonly every: Duration };
    /** Upgrade to a home's later packages before its pages. */
    readonly upgrade?: ObjectStore["upgrade"];
    /** How long the log retains followed changes, absent for the database's own. */
    readonly log?: { readonly retention: Duration };
    /** The publications served and followed beside the objects' and policies' ones. */
    readonly publications?: readonly sync.Publication[];
    /** Whether reads of the objects record access events, as the space's audit setting asks. */
    readonly isAccessAudited?: boolean;
    /** The environment calls run and controllers reconcile in: its clock and randomness. */
    readonly environment: Environment;
    /** The providers reconciling the served kinds' resources, if the store reconciles any. */
    readonly provisioned?: ResourceControllerOptions;
}

/** A store's routes: each served object's procedures by its key. */
export type ObjectRouter = Readonly<Record<string, Router<ProcedureRouter, RequestContext>>>;

/** A store serving object types' methods over one database. */
export class ObjectStore {
    /** The access replica subjects cached by scope at the replica table's commit version. */
    readonly #accessSubjects = new Map<
        string,
        { readonly version: number; readonly subjects: readonly Subject[] }
    >();
    /** Queued follower updates waiting to commit together in one transaction. */
    readonly #pendingFollowers: {
        readonly rows: readonly Select<typeof shapeFollower>[];
        readonly resolve: () => void;
        readonly reject: (error: unknown) => void;
    }[] = [];
    /** Whether a follower batch flush is scheduled or committing. */
    #isFlushingFollowers = false;
    /** The database with the objects. */
    readonly database: DatabaseConnection;
    /** Open a package's release a scope runs, or a given version, absent for none. */
    readonly release:
        | ((
              view: Snapshot,
              scope: string,
              packageId: PackageId,
              version?: string,
          ) => Promise<BuildReader | undefined>)
        | undefined;
    /** The partition's blobs, kept alive by its rows' blob columns. */
    readonly blobs: BlobStore;
    /** Read the key files are signed with, absent for a store serving no methods. */
    readonly #callKey: CallKey | undefined;
    /** The key files are signed with, once it was read. */
    #fileKey: Promise<HmacKey> | undefined;
    /** The principal of the store's work: controllers, settlements and in-process changes. */
    readonly principal: Subject;
    /** The partitions the store serves, its own first, none for its principal's scope alone. */
    readonly partitions: readonly string[];
    /** The journal of executed mutations, recorded only by a store serving methods. */
    readonly #journal: Journal | undefined;
    /** The package the store serves, as the audit records it. */
    readonly origin: Omit<AuditOrigin, "scope">;
    /** What the process's jobs read beyond the database, which names the loop's position. */
    readonly #configuration: JsonValue;
    /** The feed serving every sync. */
    readonly feed: dataflow.Feed;
    /** The feed's watched tables as a Set for O(1) commit-scope checks. */
    #feedTables: ReadonlySet<Table>;
    /** The claim type recording the names of the served objects' unique indexes. */
    readonly directory: UniverseDirectory | undefined;
    /** The unified space-wide search index, created on first use. */
    #search: SearchIndex | undefined;
    /** Tables confirmed empty at their current commit version, avoiding repeated scans. */
    readonly #emptyTables = new Map<string, number>();
    /** Cached map of served and dependency builds by digest for the current catalog. */
    #buildsCache:
        | { readonly catalog: Catalog; readonly builds: Once<Map<Digest, BuildReader>> }
        | undefined;
    /** Cached store descriptions by protocol for the current catalog. */
    #describeCache:
        | { readonly catalog: Catalog; readonly byProtocol: Map<string, Once<StoreDescription>> }
        | undefined;
    /** The job sets of the builds' declarations as last read, with the served packages of each. */
    #kindSets: readonly {
        /** The packages of the build and of the kinds it declares. */
        readonly entries: readonly Catalog["served"][number][];
        /** The jobs. */
        readonly set: ControllerSet;
    }[] = [];
    /** Cached distinct object types each build declares actions on, computed once per digest. */
    readonly #buildActionTargets = new Map<Digest, Once<ObjectTypeReference[]>>();
    /** The distinct declaration kinds each content-addressed build contains, cached by digest. */
    readonly #buildDeclarationKinds = new Map<
        Digest,
        Once<{ readonly kindPackageId: PackageId; readonly kind: string }[]>
    >();
    /** The memory store with the served ephemeral objects. */
    readonly ephemeral: EphemeralStorage | undefined;
    /** Open a principal's live link for one of its streams, absent without links. */
    readonly connect: ((subject: Subject) => Promise<() => Promise<void>>) | undefined;
    /** Verify a principal acting as another it may impersonate, absent without a universe. */
    readonly #impersonate: ((acting: Subject, subject: Subject) => Promise<Caller>) | undefined;
    /** Report whether a caller's installation answers approvals for its person, absent for none. */
    readonly #canApprove: ObjectStoreOptions["canApprove"];
    /** Refuse a caller the store does not answer now, or whose writes it refuses. */
    readonly #refuse: ObjectStoreOptions["refuse"];
    /** Wait until the store refuses nobody. */
    readonly #awaitOpen: ObjectStoreOptions["awaitOpen"];
    /** The subscriptions the database follows to maintain its replicas. */
    readonly subscriber: Subscriber | undefined;
    /** Read how the store has its scope's chain: home, follower, pending, or absent with none. */
    readonly chain: (view: Snapshot) => Promise<ChainOptions | PendingChain | undefined>;
    /** The publications the store serves and follows beside its objects' and policies' ones. */
    readonly publications: readonly sync.Publication[];
    /** The store's writer of ephemeral rows at the homes it follows, one per process. */
    readonly writerId: string;
    /** The device the store runs on, partitioning device-scoped local objects. */
    readonly device: Subject | undefined;
    /** The most replicated rows, absent to delete the rows of closed queries. */
    readonly storage: { readonly rows: number } | undefined;
    /** How often the followed replicas' merged changes arrive, absent for each change. */
    readonly refresh: { readonly every: Duration } | undefined;
    /** Upgrade to a home's later packages, absent where only servers replace the types. */
    readonly upgrade:
        | ((
              packages: readonly PackageVersion[],
              remote: ObjectRemote,
              scope: string,
          ) => Promise<void>)
        | undefined;
    /** How long the log retains followed changes in milliseconds, absent for none. */
    readonly #retention: number | undefined;
    /** The moment after which compacting the log is due, at once on start. */
    #compactionDue = 0;
    /** The listeners of the events the followed replicas bring, by topic. */
    readonly #listeners = new Map<string, Set<(event: JsonValue) => void>>();
    /** The listeners of the followed replicas' refusals. */
    readonly #refusals = new Set<(error: unknown, scope: string) => void>();
    /** The relays of every event the followed replicas bring. */
    readonly #relays = new Set<(broadcasts: readonly sync.Broadcast[]) => void>();
    /** The node's writes of rows homed elsewhere, absent for a store writing none. */
    readonly outbox: Outbox | undefined;
    /** Open an audit recorder for a scope and caller, with its calls' request and component. */
    readonly audit: (
        scope: string,
        caller: AccessContext,
        options: AuditRecorderOptions,
    ) => AuditRecorder;
    /** The spans and logs of the store and its followers, on the environment's telemetry. */
    readonly instruments: TelemetryScope;
    /** The environment calls run and controllers reconcile in: its clock and randomness. */
    readonly environment: Environment;
    /** Whether reads of the objects record access events. */
    readonly isAccessAudited: boolean;
    /** The replicas the objects stream to clients and databases below. */
    readonly source: ObjectSource;
    /** The replicas the store follows into its database. */
    readonly sink: ObjectSink;
    /** Each row shape's last listing. */
    readonly #rowListings = new Map<RowShape, RowListing>();
    /** Each active follower shape's parsed form, by its stored scope, queries and subject. */
    #followedShapes = new Map<string, Shape>();
    /** The host of the handlers that run in isolates. */
    readonly handlerHost = new ObjectHandlerHost();
    /** The options each catalog compiles with, apart from the servers and handler clients. */
    readonly #compiling: Omit<CatalogOptions, "servers" | "handlerClients">;
    /** The policies of described types no server here serves yet. */
    #established: readonly Policy[] = [];
    /** The installations the store will serve once they start, with their packages. */
    #pending: ReadonlyMap<Identifier<"installation">, PackageId> = new Map();
    /** The packages, types, routes, tables and access rules the store serves. */
    #catalog: Catalog;
    /** The sources the catalog was compiled from, those it refuses among them. */
    #sources: Required<Pick<CatalogOptions, "servers" | "handlerClients">>;
    /** The handler of each served package, by its catalog entry. */
    #handlers = new Map<
        Catalog["served"][number],
        PackageHandler & { readonly objects: ObjectStore }
    >();
    /** The served types, watched tables and packages, as canonical text. */
    #version = "";
    /** The next or running loop, its stop signal, and its run. */
    #loop = Promise.withResolvers<{
        readonly loop: ControlLoop;
        readonly stopping: AbortSignal;
        readonly stopped: Promise<void>;
    }>();
    /** Aborts once the served jobs change. */
    #reloading = new AbortController();
    /** Settles once the loop runs the jobs of every reload and dropped the positions it left. */
    #updating: PromiseWithResolvers<void> | undefined;
    /** Aborts once the store serves other types, which streams that left some out recompile at. */
    #serving = new AbortController();
    /** The shared readiness wait and its server's stop. */
    #readiness: { readonly wait: Promise<void>; readonly signal: AbortSignal } | undefined;
    /** The health of each server waiting on the replicas gating readiness. */
    readonly #waiting = new Set<Health>();
    /** The position and written scopes of the latest logged commit through this store. */
    #lastCommit:
        | { readonly position: LogPosition; readonly scopes: ReadonlySet<string> }
        | undefined;
    /** Write a transaction's recorded calls at its commit. */
    readonly #calls: BatchWriter<() => JournalRecord> = async (items, committing) => {
        await this.journal.write(
            items.map((item) => item()),
            committing,
        );
    };

    /** Declare the database a store of some packages migrates, with some more tables. */
    static declare(
        packages: readonly ObjectPackage[],
        tables: readonly Table[],
        follows: readonly ObjectType[],
    ) {
        return defineDatabase({
            name: "main",
            ...tablesOf({
                packages: [objectPackage, ...packages],
                follows,
                tables,
            }),
        });
    }

    /** Open a store homing a scope, writing its row unless its chain delivers it. */
    static async memory(scope: ObjectReference, options: MemoryStoreOptions): Promise<ObjectStore> {
        // serve the packages as the scope's own, homing a partition scope's partition
        const types = options.servers.flatMap((server) =>
            Object.values(server.implementation.package.objects),
        );
        const policies = [
            principal.space,
            ...(options.policies ?? []).map((each) => ("policy" in each ? each.policy : each)),
            ...types.flatMap((type) => [type.policy, ...type.scopes.map((each) => each.policy)]),
        ];
        const isPartition =
            scope.id !== Scope.universe.id &&
            policies.some((policy) => policy.is(scope) && policy.definition.partition === true);
        const store = new ObjectStore({
            ...(isPartition ? { partitions: [scope.id] } : {}),
            ...options,
        });

        // leave the row of a follower or a pending chain to the chain, which delivers it
        const { environment } = store;
        const chain = await store.chain(store.database.snapshot());
        if (chain?.kind === "follower" || chain?.kind === "pending") {
            return store;
        }
        // refuse a home whose reference and chain disagree on its parent
        else if (chain?.kind === "home" && scope.scope !== chain.parent) {
            throw new TypeError(
                `scope '${scope.id}' is invalid: its reference is below '${scope.scope}', its chain's parent is '${chain.parent}'`,
            );
        }

        // write the row once below the parent, which the universe has without storing it
        const ancestors = scope.scope === Scope.universe.id ? [] : [scope.scope];
        await store.database.commit(async (transaction) => {
            // leave a scope received already, and the universe
            const [received] = await Scope.read(transaction.view(), [scope.id]);
            if (received !== undefined || scope.id === Scope.universe.id) {
                return;
            }

            // receive it as the store's principal
            const authorization = new accessControl.Authorization(
                store.authorizer,
                transaction,
                () => AccessContext.of(Caller.of(store.principal), environment.clock.now()),
                environment,
                { within: async () => [] },
            );
            await authorization.receive(scope, ancestors);
        });

        return store;
    }

    /** Serve object types over one database. */
    constructor(given: ObjectStoreOptions) {
        // take the blobs of the event log, else the given ones, and their database
        this.blobs = given.events === undefined ? given.blobs : given.events.blobs;
        this.database = this.blobs.database;

        // run as the installation serving the store, else as the given principal, refusing a second remote
        const { server } = given;
        if (server !== undefined && given.remote !== undefined) {
            throw new TypeError("an installation's replicated rows must change through its remote");
        }
        this.principal =
            server === undefined
                ? present(given.principal, "the store's principal")
                : principal.installation.reference(server.scope, server.installation);
        this.partitions = [...new Set(given.partitions ?? [])];

        // store the stores, machines, releases and settings the store runs with
        this.release = given.release;
        this.#callKey = given.callKey;
        this.environment = given.environment;
        this.directory = given.directory;
        this.chain = given.chain;
        this.publications = given.publications ?? [];
        this.ephemeral = given.ephemeral;
        this.connect = given.connect;
        this.#impersonate = given.impersonate;
        this.#canApprove = given.canApprove;
        this.#refuse = given.refuse;
        this.#awaitOpen = given.awaitOpen;
        this.isAccessAudited = given.isAccessAudited ?? false;
        this.origin = { ...given.origin, package: PackageVersion.of(given.origin.package) };
        this.#configuration = given.configuration ?? null;
        this.instruments = TelemetryScope.of(
            import.meta.destack.package,
            given.environment.telemetry,
        );

        // compile what the servers serve, then follow its tables in one feed
        const partition = this.home;
        this.#compiling = {
            ...given,
            database: this.database,
            blobs: this.blobs,
            principal: this.principal,
            handlerHost: this.handlerHost,
            ...(partition === undefined ? {} : { partition }),
        };
        const start = this.#startCompile();
        this.#sources = { servers: given.servers, handlerClients: given.handlerClients ?? [] };
        this.#catalog = Catalog.compile({ ...this.#compiling, ...this.#sources });
        this.#recordCompile("open", this.#catalog, undefined, start);
        this.feed = new dataflow.Feed(this.database, this.#catalog.tables, {});
        this.#feedTables = new Set(this.feed.tables);
        this.#declare();

        // place the followed replicas, write ephemeral rows as one writer, and bound the replicas by the budget
        this.writerId = RequestId.create(this.environment);
        this.device = given.device;
        this.storage = given.storage;
        this.refresh = given.refresh;
        this.upgrade = given.upgrade;
        this.#retention =
            given.log === undefined ? undefined : Duration.milliseconds(given.log.retention);

        // follow the replicas through the remote and given publisher
        this.subscriber = this.#following(
            server === undefined ? given.remote : server.remote,
            given.publisher,
        );
        this.outbox = given.outbox === undefined ? undefined : new Outbox(this, given.outbox);

        // record the calls, the audit and the replicas
        this.#journal = ObjectStore.#journalOf(this.#catalog, given);
        this.audit = (scope, caller, recording) =>
            AuditRecorder.scoped(this.journal, this.origin)(scope, caller, recording);
        this.source = new ObjectSource(this);
        this.sink = new ObjectSink(this);

        // implement each served package, the first one also running the store's controllers
        this.#implement();
    }

    /** Authorize the policies of described types before a server here serves their packages. */
    establish(policies: readonly Policy[]): void {
        // leave the policies the catalog decides already
        const { authorizer } = this.#catalog;
        const added = policies.filter(
            (policy) => authorizer.schema.find(policy.typeReference) === undefined,
        );
        if (added.length === 0) {
            return;
        }

        // compile the catalog once with the newly established policies added
        const start = this.#startCompile();
        const next = [...this.#established, ...added];
        const combined = [...(this.#compiling.policies ?? []), ...next];
        const catalog = Catalog.compile(
            {
                ...this.#compiling,
                ...this.#sources,
                policies: combined,
            },
            this.#catalog,
        );
        this.#recordCompile("establish", catalog, this.#catalog, start);
        this.#established = next;
        this.#catalog = catalog;
    }

    /** Compile a catalog of servers and handler clients, with the policies they leave. */
    #compile(
        servers: readonly PackageSource[],
        handlerClients: readonly ObjectHandlerClient[],
        established: readonly Policy[],
        cause: CatalogCause,
    ): { readonly catalog: Catalog; readonly established: readonly Policy[] } {
        // compile the servers' catalog, then keep the undecided established policies
        const start = this.#startCompile();
        const options = { ...this.#compiling, servers, handlerClients };
        const served = Catalog.compile(options, this.#catalog);
        const left = established.filter(
            (policy) => served.authorizer.schema.find(policy.typeReference) === undefined,
        );
        const policies = [...(options.policies ?? []), ...left];

        // compile again with the policies left, then record the compile
        const catalog =
            left.length === 0 ? served : Catalog.compile({ ...options, policies }, served);
        this.#recordCompile(cause, catalog, this.#catalog, start);

        return { catalog, established: left };
    }

    /** Start timing a catalog's compile. */
    #startCompile(): CompileStart {
        const { clock, telemetry } = this.environment;

        return { world: clock.now(), host: telemetry.monotonic.now() };
    }

    /** Record a catalog's compile: its cause, its size, and whether its declared types changed. */
    #recordCompile(
        cause: CatalogCause,
        catalog: Catalog,
        previous: Catalog | undefined,
        start: CompileStart,
    ): void {
        // compare the declared types by reference with the previous catalog's
        const earlier: ReadonlySet<string> = previous?.references ?? new Set();
        const added = [...catalog.references.difference(earlier)];
        const removed = [...earlier.difference(catalog.references)];
        const isChanged = previous === undefined || added.length + removed.length > 0;

        // log a change of the declared types, with the types added and removed
        if (added.length + removed.length > 0) {
            this.instruments.log.info("destack.object.catalog.changed", {
                "destack.object.catalog.cause": cause,
                "destack.object.catalog.added": added,
                "destack.object.catalog.removed": removed,
            });
        }

        // record it as a span over its time
        this.instruments.span.record(
            "destack.object.catalog.compile",
            {
                "destack.object.catalog.cause": cause,
                "destack.object.catalog.servers": catalog.servers.length,
                "destack.object.catalog.handler_clients": catalog.handlerClients.length,
                "destack.object.catalog.types": catalog.declared.length,
                "destack.object.catalog.is_changed": isChanged,
            },
            {
                start: start.world,
                end: this.environment.clock.now(),
                elapsed: this.environment.telemetry.monotonic.now() - start.host,
            },
        );
    }

    /** Serve other servers and handler clients, keeping the packages read before. */
    apply(
        servers: readonly PackageSource[],
        handlerClients: readonly ObjectHandlerClient[],
    ): readonly (PackageHandler & { readonly objects: ObjectStore })[] {
        // skip recompilation when the servers and handler clients are unchanged
        const before = this.#sources;
        if (
            isSameList(servers, before.servers) &&
            isSameList(handlerClients, before.handlerClients)
        ) {
            return this.packages;
        }

        // compile the new catalog, reusing the current one's reads of unchanged servers
        const compiled = this.#compile(servers, handlerClients, this.#established, "apply");
        const { catalog } = compiled;

        // refuse methods in a store started without the journal recording them
        if (catalog.isServing && this.#journal === undefined) {
            throw new TypeError("a store started without methods has no journal for new ones");
        }
        this.#established = compiled.established;
        this.#sources = { servers, handlerClients };
        this.#catalog = catalog;

        // declare its tables to the database, the feed and the search index, then implement its packages
        this.#declare();
        this.feed.declare(this.#catalog.tables);
        this.#feedTables = new Set(this.feed.tables);
        this.#search?.declare(this.#catalog.objects);
        this.#implement();

        return this.packages;
    }

    /** The package sources the store serves, in order. */
    get servers(): readonly PackageSource[] {
        return this.#catalog.servers;
    }

    /** The handler clients the store serves the installations of. */
    get handlerClients(): readonly ObjectHandlerClient[] {
        return this.#catalog.handlerClients;
    }

    /** The installations the store refuses, with why. */
    get refused(): readonly CatalogExclusion[] {
        return this.#catalog.refused;
    }

    /** The installations the store leaves out until types they refer to are served, with why. */
    get waiting(): readonly CatalogExclusion[] {
        return this.#catalog.waiting;
    }

    /** The tables whose changes relist the replicas: the chains', shapes' and followers'. */
    get watched(): readonly Table[] {
        // relist when chained rows, fixed shapes' rows or rows a row shape reads change, and when a follower changes
        const { shapes, chained } = this.#catalog;
        const queries = shapes.flatMap((shape) => ("queries" in shape ? shape.queries : []));

        return this.subscriber === undefined
            ? []
            : [
                  ...chained,
                  ...queries.map((query) => Shape.typeOf(query, this.#types).table),
                  ...shapes.flatMap((shape) =>
                      "from" in shape ? [shape.from.table, ...(shape.reads ?? [])] : [],
                  ),
                  shapeFollower,
              ];
    }

    /** The served packages' implementations, in the order of their servers. */
    get packages(): readonly (PackageHandler & { readonly objects: ObjectStore })[] {
        return this.#catalog.served.map((entry) =>
            present(this.#handlers.get(entry), `the handler of ${entry.package.name}`),
        );
    }

    /** Declare the tables of the objects and replicas stored in the database. */
    #declare(): void {
        this.database.state.declare(this.#catalog.stored);
    }

    /** Serve each newly served package, and update the loop once the served jobs change. */
    #implement(): void {
        // keep the handlers of packages still served
        const { served } = this.#catalog;
        this.#handlers = new Map(
            served.map((entry) => [
                entry,
                this.#handlers.get(entry) ?? this.#packageHandler(entry),
            ]),
        );

        // update the loop to changed jobs
        const types = [...this.objects, ...this.#catalog.provisioned].map((object) =>
            ObjectTypeReference.key(object.typeReference),
        );
        const watched = [...this.watched, ...this.replicated.map((each) => each.table)].map(
            (table) => table[TABLE].sqlName,
        );
        const packages = served.map(({ package: { id }, source }) => {
            const isLocal = "kind" in source && source.kind === "local";

            return isLocal
                ? [id]
                : [id, ObjectStore.#build(source).manifest.lists.declarations.digest];
        });
        const version = canonicalize([
            [...new Set(types)].toSorted(),
            [...new Set(watched)].toSorted(),
            packages,
        ]);
        if (version !== this.#version) {
            this.#version = version;
            this.#reloading.abort();
            this.#updating ??= Promise.withResolvers();
            // install the next signal first, so a stream listening again hears the change after this one
            const previous = this.#serving;
            this.#serving = new AbortController();
            previous.abort();
        }
    }

    /** The served catalog's version, which changes with its types, watched tables or packages. */
    get version(): string {
        return this.#version;
    }

    /** The signal aborting once the store serves other types. */
    get serving(): AbortSignal {
        return this.#serving.signal;
    }

    /** The object types served. */
    get objects(): readonly ObjectType[] {
        return this.#catalog.objects;
    }

    /** Read every row of a type the store holds in its scope. */
    async rows(object: ObjectType): Promise<Row[]> {
        const database = await this.#databaseOf(object, this.scope);

        return await database.snapshot().read(object.table).findMany({});
    }

    /** The types whose queries run over rows replicated here, never followed nor changed here. */
    get replicas(): readonly ObjectType[] {
        return this.#catalog.replicas;
    }

    /** The evaluator of the served objects' policies. */
    get authorizer(): Authorizer {
        return this.#catalog.authorizer;
    }

    /** The files with the served external objects. */
    get external(): readonly ExternalStorage[] {
        return this.#catalog.external;
    }

    /** The durable types the store serves or decides, whose rows stand for their principals. */
    get decided(): readonly ObjectType[] {
        return this.#catalog.decided;
    }

    /** Read the graph a type's queries compile against: the served types', else the followed. */
    graph(object: ObjectType): RelationGraph {
        return this.#catalog.servedKeys.has(ObjectTypeReference.key(object.typeReference))
            ? this.relations
            : this.#catalog.followed;
    }

    /** The types follower replicas compile against: the followed and the decided. */
    get followed(): RelationGraph {
        return this.#catalog.followed;
    }

    /** The relations between the object types served, which the served queries compile against. */
    get relations(): RelationGraph {
        return this.#catalog.relations;
    }

    /** The served durable object types. */
    get durable(): readonly ObjectType[] {
        return this.#catalog.durable;
    }

    /** The served or authorized durable types whose rows the database replicates from home. */
    get replicated(): readonly ObjectType[] {
        return this.#catalog.replicated;
    }

    /** The types this database replicates from their home: authorized and followed. */
    get #replicaTypes(): readonly ObjectType[] {
        return [...this.#catalog.replicated, ...this.#catalog.replicas];
    }

    /** Find a call's type among the types the store serves, replicates or follows. */
    typeOf(call: Pick<sync.Call, "type">): ObjectType | undefined {
        return ObjectType.find(this.#types, call);
    }

    /** Wait for these installations to start before refusing their packages' types for good. */
    setPending(installations: ReadonlyMap<Identifier<"installation">, PackageId>): void {
        // log a change of the pending installations, and retire the types of those gone
        const ids = new Set(installations.keys());
        const isChanged = new Set(this.#pending.keys()).symmetricDifference(ids).size > 0;
        this.#pending = installations;
        if (isChanged) {
            this.instruments.log.info("destack.object.store.pending", {
                "destack.object.store.pending": [...ids],
            });
            this.#search?.declare(this.#catalog.objects);
        }
    }

    /** The installations that do not serve, with their packages: pending, waiting or refused. */
    get #missing(): ReadonlyMap<Identifier<"installation">, PackageId> {
        const exclusions = [...this.waiting, ...this.refused];

        return new Map([
            ...this.#pending,
            ...exclusions.map((each) => [each.installation, each.packageId] as const),
        ]);
    }

    /** Read a type of the store, refusing it as starting while its package is pending. */
    requireType(reference: ObjectTypeReference): ObjectType {
        // take a type the store serves, replicates or follows
        const type = this.typeOf({ type: reference });
        if (type !== undefined) {
            return type;
        }

        // refuse it as starting while its package's installation does, else for good
        this.requireServer(reference);
        throw ObjectError.of(
            "TYPE_NOT_FOUND",
            `object type ${reference.type} of server '${reference.packageId}' not found`,
        );
    }

    /** Refuse a type the store lacks while an installation of its package does not serve. */
    requireServer(reference: ObjectTypeReference): void {
        // list the package's installations that do not serve
        const installations = [...this.#missing]
            .filter(([, packageId]) => packageId === reference.packageId)
            .map(([installation]) => installation);

        // refuse the type until they serve
        if (installations.length > 0) {
            throw ObjectError.of(
                "SERVER_UNAVAILABLE",
                `server '${reference.packageId}' is unavailable: the store does not serve its ${reference.type} until '${installations.join("', '")}' start`,
                { retryAfter: STARTING_RETRY_MILLISECONDS },
            );
        }
    }

    /** Forget what belongs to the serving machine in a restored store. */
    async forgetMachine(): Promise<void> {
        // drop every replica and its followed rows through @destack/sync
        const { database } = this;
        await dataflow.Replica.dropAll(database, {
            isHome: (table, row) => this.isHome(table, row),
        });

        // clear every table whose rows belong to the serving machine
        await database.transaction(async (transaction) => {
            for (const table of STORE_MACHINE_TABLES) {
                await transaction.delete(table);
            }
        });
    }

    /** Find the object a value names in the store: by identifier, live key, or former key. */
    async find(type: ObjectTypeReference, value: string): Promise<ObjectReference | undefined> {
        // find it through its type, in a snapshot of the database
        const found = present(this.typeOf({ type }), `the type '${type.type}'`);
        const held = await found.find(this.database.snapshot(), value);

        return held === undefined ? undefined : { ...type, ...held };
    }

    /** The types the store serves, replicates or follows. */
    get #types(): readonly ObjectType[] {
        return [...this.objects, ...this.#replicaTypes, ...this.#follows];
    }

    /** The types the store answers queries of: served, replicated and followed ones. */
    get #queryable(): readonly ObjectType[] {
        return [...this.objects, ...this.replicas, ...this.#follows];
    }

    /** The types the served code follows, whose rows live at their homes. */
    get #follows(): readonly ObjectType[] {
        return this.#catalog.follows;
    }

    /** The scope's branch types, absent for a store without branches. */
    get branch(): BranchType | undefined {
        return this.#catalog.branch;
    }

    /** The providers reconciling the served kinds' resources, none for a store reconciling none. */
    get providers(): ResourceControllerOptions["providers"] {
        return this.#catalog.providers;
    }

    /** Converge every unapplied live resource in a space directly. */
    async provision(scope: Identifier<"space">, reconciliation: Reconciliation): Promise<void> {
        await Promise.all(
            this.#catalog.resources.map((resource) =>
                resource.provision(this, scope, reconciliation),
            ),
        );
    }

    /** The declarations installed object types resolve against: the types, policies and kinds. */
    get known(): readonly KnownDeclaration[] {
        return this.#catalog.known;
    }

    /** The current catalog's object types, by table. */
    get index(): ObjectTypeIndex {
        return this.#catalog.index;
    }

    /** The clock calls run and controllers reconcile at, its environment's. */
    get clock(): Clock {
        return this.environment.clock;
    }

    /** Read the implementation of a package the store serves, refusing one it serves not. */
    package(handle: Package): PackageHandler & { readonly objects: ObjectStore } {
        const found = this.packages.find((each) => each.package.id === handle.id);
        if (found === undefined) {
            throw new TypeError(`the store does not serve package '${handle.name}'`);
        }

        return found;
    }

    /** Follow the shapes and the chains, absent for a root store following nothing. */
    #following(
        remote: ObjectRemote | undefined,
        publisher: ((home: string) => sync.Publisher) | undefined,
    ): Subscriber | undefined {
        // skip the subscriber of a root store without follows
        if (this.#catalog.follows.length === 0 && remote === undefined && publisher === undefined) {
            return undefined;
        }

        // place the replicas in the store's scope, toward each scope's home
        const target = this.scope;

        // open homes through the publisher or the remote
        const open = publisher ?? (remote === undefined ? undefined : (_home: string) => remote);

        // follow the catalog's shapes and chains
        return {
            remote,
            ...(open === undefined ? {} : { publisher: open }),
            subscriptions: async (view, changes) => {
                // read and parse the active followers once
                const live = this.#liveShapes(await this.#liveFollowers(view));
                const followed = await this.#shapeSubscriptions({
                    target,
                    view,
                    live,
                    ...(changes === undefined ? {} : { changes }),
                });
                const chainedEntries = (await this.sink.chains(target, view)).map(
                    ({ subscription, home }) => ({ subscription, home }),
                );

                // follow the principal's access rows in each scope a predicting store follows anything at
                const access = this.outbox === undefined ? [] : this.#accessEntries(live);

                return [...chainedEntries, ...access, ...followed];
            },
        };
    }

    /** Describe the packages the store serves with their builds, a protocol's alone when given. */
    describe(protocol?: string): Promise<StoreDescription> {
        // reuse the description for the current immutable catalog and protocol
        const catalog = this.#catalog;
        if (this.#describeCache?.catalog !== catalog) {
            this.#describeCache = { catalog, byProtocol: new Map() };
        }
        const key = protocol ?? "";
        const described = this.#describeCache.byProtocol.get(key) ?? new Once();
        this.#describeCache.byProtocol.set(key, described);

        return described.get(() => this.#describe(protocol));
    }

    /** Compute the description of the packages the store serves for the current catalog. */
    async #describe(protocol?: string): Promise<StoreDescription> {
        // describe each served package by its build, at its installation or as a builtin
        const served = await Promise.all(
            this.#catalog.served.map(async (entry) => {
                // read its build and the package it declares
                const reader = ObjectStore.#build(entry.source);
                const build = await reader.digest();
                const declared = await PackageDescription.of(reader);

                return {
                    packageId: entry.package.id,
                    ...(declared === undefined ? {} : { description: declared.description }),
                    scope: entry.server?.scope ?? this.principal.id,
                    installation:
                        entry.server === undefined
                            ? null
                            : { id: entry.server.installation, name: entry.server.name },
                    build,
                    types: entry.objects
                        .filter((type) => type.listing !== undefined)
                        .filter((type) => protocol === undefined || type.package.id === protocol)
                        .map((type) => ObjectTypeEntry.of(type)),
                    actions: await this.#actionTargets(build, reader),
                    kinds: await this.#declarationKinds(build, reader),
                };
            }),
        );

        // describe each isolated installation serving no package here, such as one shipping views alone
        const described = new Set(served.map((each) => each.installation?.id));
        const unserved = await Promise.all(
            this.#catalog.handlerClients
                .filter((client) => !described.has(client.server.installation))
                .map(async ({ server }) => {
                    const build = await server.build.digest();

                    return {
                        packageId: BuildManifest.package(server.build.manifest).id,
                        scope: server.scope,
                        installation: { id: server.installation, name: server.name },
                        build,
                        types: [],
                        actions: await this.#actionTargets(build, server.build),
                        kinds: await this.#declarationKinds(build, server.build),
                    };
                }),
        );

        // describe each dependency package once, such as a library that declares settings
        const listed = new Set([...served, ...unserved].map((each) => each.build));
        const dependencies = await this.#dependencies();
        const libraries = await Promise.all(
            dependencies.map(async (reader) => {
                const build = await reader.digest();

                return {
                    packageId: BuildManifest.package(reader.manifest).id,
                    scope: this.principal.id,
                    installation: null,
                    build,
                    types: [],
                    actions: await this.#actionTargets(build, reader),
                    kinds: await this.#declarationKinds(build, reader),
                };
            }),
        );
        const unlisted = libraries.filter(
            (each, index) =>
                !listed.has(each.build) &&
                libraries.findIndex((other) => other.build === each.build) === index,
        );

        // list a protocol's packages alone to a caller connected through it, and digest the list
        const packages = [...served, ...unserved, ...unlisted].filter(
            (each) => protocol === undefined || each.types.length > 0,
        );
        const digest = await Digest.of(JSON.stringify(packages), this.environment.crypto);

        return { digest, packages };
    }

    /** Map the served builds and their dependency builds by digest, cached per catalog. */
    #builds(): Promise<Map<Digest, BuildReader>> {
        // reuse the build map for the current immutable catalog
        const catalog = this.#catalog;
        if (this.#buildsCache?.catalog !== catalog) {
            this.#buildsCache = { catalog, builds: new Once() };
        }

        return this.#buildsCache.builds.get(async () => {
            // digest each served package, isolate and dependency build once per catalog
            const sources = [
                ...catalog.served.map((entry) => entry.source),
                ...catalog.handlerClients,
            ];
            const opened = [
                ...sources.map((source) => ObjectStore.#build(source)),
                ...(await this.#dependencies()),
            ];
            const digests = await Promise.all(opened.map((build) => build.digest()));

            return new Map(digests.map((digest, index) => [digest, nth(opened, index)]));
        });
    }

    /** List the distinct object types a build declares actions on, cached per digest. */
    #actionTargets(build: Digest, reader: BuildReader): Promise<ObjectTypeReference[]> {
        const targeted = this.#buildActionTargets.get(build) ?? new Once();
        this.#buildActionTargets.set(build, targeted);

        return targeted.get(async () => {
            // extract distinct target object types from declared actions
            const declarations = await reader.declarations();
            const targets = new Map<string, ObjectTypeReference>();
            for (const declared of ACTION_KIND.select(declarations)) {
                const target = declared.description.call;
                if (target !== undefined) {
                    const reference = { packageId: target.packageId, type: target.type };
                    targets.set(ObjectTypeReference.key(reference), reference);
                }
            }

            return [...targets.values()];
        });
    }

    /** List the distinct declaration kinds a build contains, cached per digest. */
    #declarationKinds(
        build: Digest,
        reader: BuildReader,
    ): Promise<{ readonly kindPackageId: PackageId; readonly kind: string }[]> {
        const contained = this.#buildDeclarationKinds.get(build) ?? new Once();
        this.#buildDeclarationKinds.set(build, contained);

        return contained.get(async () => {
            // extract distinct declaration kind identities from the build's declarations
            const declarations = await reader.declarations();
            const kinds = new Map<
                string,
                { readonly kindPackageId: PackageId; readonly kind: string }
            >();
            for (const declared of declarations) {
                const key = Kind.key(declared.kindPackageId, declared.kind);
                if (!kinds.has(key)) {
                    kinds.set(key, {
                        kindPackageId: declared.kindPackageId,
                        kind: declared.kind,
                    });
                }
            }

            return [...kinds.values()];
        });
    }

    /** Read the dependency builds of each served package and isolate. */
    async #dependencies(): Promise<BuildReader[]> {
        const sources = [
            ...this.#catalog.served.map((entry) => entry.source),
            ...this.#catalog.handlerClients,
        ];
        const opened = await Promise.all(
            sources.map(async (source) => await ObjectStore.#dependenciesOf(source)),
        );

        return opened.flat();
    }

    /** Read the dependency builds of a served package or isolate. */
    static async #dependenciesOf(
        source: PackageSource | ObjectHandlerClient,
    ): Promise<readonly BuildReader[]> {
        // open an isolate's, then a builtin's or an installation's
        if (!("kind" in source)) {
            return await source.server.dependencies();
        }
        switch (source.kind) {
            case "builtin":
                return await source.dependencies();
            case "installation":
                return await source.server.dependencies();
            case "local":
                return [];
        }
    }

    /** Read the build a served package runs from, refusing local code, which has none. */
    static #build(source: PackageSource | ObjectHandlerClient): BuildReader {
        // read an isolate's build, then a builtin's or an installation's
        if (!("kind" in source)) {
            return source.server.build;
        }
        switch (source.kind) {
            case "builtin":
                return source.build;
            case "installation":
                return source.server.build;
            case "local":
                throw new TypeError(
                    `cannot describe package '${source.implementation.package.name}': served as local code without a build`,
                );
        }
    }

    /** Resolve a path below a space to what it locates, as the request's caller reads it. */
    async resolve(
        scope: string,
        path: readonly [string, ...string[]],
        state: Readonly<Record<string, string>>,
        context: RequestContext,
    ): Promise<Location> {
        // take an installation by its name
        const [segment, ...deeper] = path;
        const installed = this.#installations().find((server) => server.name === segment);
        if (installed !== undefined) {
            const object = principal.installation.reference(scope, installed.installation);
            const read = ViewDescription.read(this.#declared(segment), `/${deeper.join("/")}`);

            return { object, view: read.view ?? null, path: read.path, state };
        }
        // refuse segments below any other object
        else if (deeper.length > 0) {
            throw ObjectError.of(
                "ADDRESS_NOT_FOUND",
                `address '${path.join("/")}' of '${scope}' not found: nothing lies below '${segment}'`,
            );
        }

        // take the one object the segment identifies or keys
        const object = await this.#object(scope, segment, context);
        if (object === undefined) {
            throw ObjectError.of(
                "ADDRESS_NOT_FOUND",
                `address '${segment}' of '${scope}' not found: no installation or object of that name`,
            );
        }

        return { object, view: null, path: "/", state };
    }

    /** Find the page that shows a location: an installation's view, else its object's route. */
    async page(scope: string, location: Location, context: RequestContext): Promise<ViewPage> {
        // open an installation at the view it names, else its main view
        const { object } = location;
        if (principal.installation.is(object)) {
            const { name } = this.#installation(object);
            const declared = this.#declared(name);
            const view = location.view ?? ViewDescription.main(declared);
            // refuse an installation without a main view when none is asked
            if (view === undefined) {
                throw ObjectError.of("VIEW_NOT_FOUND", `main view of '${name}' not found`);
            }
            // refuse a view the installation does not declare
            else if (!Object.hasOwn(declared, view)) {
                throw ObjectError.of("VIEW_NOT_FOUND", `view '${view}' of '${name}' not found`);
            }

            return this.#page(name, view, location.path);
        }

        // open the object's strongest route, in the view the location names if any
        const shown = ObjectStore.#strongest(this.#views(), object, location.view);
        const row = await CallError.found(this.#row(scope, object, context));
        const text = this.#type(object).address.write({ ...row, id: object.id });
        const path = ViewRoute.write(shown.route, { [shown.parameter]: text });

        return this.#page(shown.installation, shown.view, path);
    }

    /** Write the page of an installation's view. */
    #page(installation: string, view: string, path: string): ViewPage {
        const description = present(this.#declared(installation)[view], `the view '${view}'`);
        const root = ViewDescription.root(view, description);

        return { installation, path: ViewPath.join(root, path) };
    }

    /** Read an installation's views by name. */
    #declared(installation: string): Readonly<Record<string, ViewDescription>> {
        const declared = this.#views().filter((each) => each.installation === installation);

        return Object.fromEntries(declared.map((each) => [each.view, each.description]));
    }

    /** Write the segments below a space that address a location, as the caller reads it. */
    async address(scope: string, location: Location, context: RequestContext): Promise<string[]> {
        // write an object alone by its key, else its identifier
        const { object } = location;
        const isInstallation = principal.installation.is(object);
        if (!isInstallation && location.view === null) {
            return [await this.#key(scope, object, context)];
        }
        // write an installation without a view by its name and the path below it
        else if (isInstallation && location.view === null) {
            const { name } = this.#installation(object);

            return [name, ...ObjectStore.#segments(location.path)];
        }

        // write the page that shows it otherwise
        const page = await this.page(scope, location, context);

        return [page.installation, ...ObjectStore.#segments(page.path)];
    }

    /** List the installations the store serves, each once: with a package here, or isolated. */
    #installations(): ServerContext[] {
        // take the served packages' installations, then the isolated ones serving none
        const served = this.#catalog.served.flatMap(({ server }) =>
            server === undefined ? [] : [server],
        );
        const known = new Set(served.map((server) => server.installation));
        const isolated = this.#catalog.handlerClients
            .map(({ server }) => server)
            .filter((server) => !known.has(server.installation));

        return [...served, ...isolated];
    }

    /** Find the served installation an object references, refusing one the store does not serve. */
    #installation(object: ObjectReference): ServerContext {
        const found = this.#installations().find((server) => server.installation === object.id);
        if (found === undefined) {
            throw ObjectError.of(
                "INSTALLATION_NOT_FOUND",
                `installation '${object.id}' of '${object.scope}' not found`,
            );
        }

        return found;
    }

    /** List the views the served installations' builds compile. */
    #views(): StoreView[] {
        return this.#installations().flatMap((server) =>
            Object.entries(ViewDescription.list(server.build.manifest)).map(
                ([view, description]) => ({
                    installation: server.name,
                    view,
                    description,
                }),
            ),
        );
    }

    /** Find the one object a segment identifies or keys among the listed types, as the caller. */
    async #object(
        scope: string,
        segment: string,
        context: RequestContext,
    ): Promise<ObjectReference | undefined> {
        // ask the served listed types living in the scope
        const types = this.#catalog.served
            .flatMap((served) => served.objects)
            .filter((type) => type.listing !== undefined)
            .filter(
                (type) =>
                    type.scopes.length === 0 || type.scopes.some((each) => each.identifies(scope)),
            );

        // find the types this segment can identify
        const identifying = types.filter((type) => type.identifies(segment));
        const keyed = types.filter((type) => type.address.schema.safeParse(segment).success);
        const candidates = identifying.length > 0 ? identifying : keyed;

        // get the object each candidate finds by the segment, none for one it does not know
        const found = await Promise.all(
            candidates.map(async (type) => {
                // follow a merged duplicate to the object it went into
                const isMerged = type.declared.mergeable !== undefined && type.identifies(segment);
                const id = isMerged
                    ? await Merge.into(this.database.snapshot(), scope, segment)
                    : segment;

                // read the row its get method finds as the caller, and take its identifier
                const get = ObjectStore.#get(type);
                const row = await CallError.found(this.#lookup(type, get, { id }, scope, context));
                const held = row === undefined ? undefined : Identified.parse(row);

                return held === undefined ? [] : [{ ...type.typeReference, scope, id: held.id }];
            }),
        );

        // take the one object, refusing several
        const [first, ...others] = found.flat();
        if (others.length > 0) {
            const kinds = found
                .flat()
                .map((each) => each.type)
                .join(", ");
            throw ObjectError.of(
                "ADDRESS_INVALID",
                `address '${segment}' is invalid: names objects of '${kinds}', so use a typed identifier`,
            );
        }

        return first;
    }

    /** Write the segment that addresses an object in its space: its key, else its identifier. */
    async #key(scope: string, object: ObjectReference, context: RequestContext): Promise<string> {
        // write the identifier of a type without a key
        const type = this.#type(object);
        if (type.keyed === undefined) {
            return object.id;
        }

        return type.readKey(await this.#row(scope, object, context)) ?? object.id;
    }

    /** Find the type of an object the store serves. */
    #type(object: ObjectReference): ObjectType {
        return present(this.typeOf({ type: object }), `the type '${object.type}'`);
    }

    /** Read the row of an object as the caller, as its type's get method answers it. */
    async #row(
        scope: string,
        object: ObjectReference,
        context: RequestContext,
    ): Promise<Readonly<Record<string, unknown>>> {
        const type = this.#type(object);
        const row = await this.#lookup(
            type,
            ObjectStore.#get(type),
            { id: object.id },
            scope,
            context,
        );

        return schema.looseObject({}).parse(row);
    }

    /** Read a type's method in a scope as the caller, filling the scope as the type routes it. */
    async #lookup(
        type: ObjectType,
        name: string,
        input: JsonObject,
        scope: string,
        context: RequestContext,
    ): Promise<unknown> {
        // build the call as a client does, refusing a method that writes
        const built = type.callFrom(name, input, scope, this.environment);
        if (built.kind !== "query") {
            throw new TypeError(`'${type.name}.${name}' writes, so it reads no address`);
        }

        // answer it in its scope as the caller
        await this.enter(context, scope, false);

        return await this.query(context.access(scope), built.call);
    }

    /** Find the name of a type's get method. */
    static #get(type: ObjectType): string {
        const [name] =
            Object.entries(type.methods).find(
                ([, method]) => Method.isRouted(method) && method.kind === "get",
            ) ?? [];

        return present(name, `the get method of ${type.name}`);
    }

    /** Split a path below a view into its segments, none for the root. */
    static #segments(path: string): string[] {
        return path.split("/").filter((segment) => segment !== "");
    }

    /** Choose the strongest route of an object among the views, in the view asked for if any. */
    static #strongest(
        views: readonly StoreView[],
        object: ObjectReference,
        asked: string | null,
    ): {
        readonly installation: string;
        readonly view: string;
        readonly route: ViewRoute;
        readonly parameter: string;
    } {
        // list each parameter of a route of the asked view taking the object's type
        const routes = views
            .filter(({ view }) => asked === null || view === asked)
            .flatMap(({ installation, view, description }) =>
                description.routes.flatMap((route) =>
                    Object.entries(route.objects)
                        .filter(
                            ([, type]) =>
                                type.packageId === object.packageId && type.type === object.type,
                        )
                        .map(([parameter]) => ({ installation, view, route, parameter })),
                ),
            );

        // refuse a view name that several installations serve
        const installations = [...new Set(routes.map((each) => each.installation))].toSorted(
            (left, right) => Ordinal.compare(left, right),
        );
        if (asked !== null && installations.length > 1) {
            throw ObjectError.of(
                "VIEW_INVALID",
                `view '${asked}' is invalid: served by installations '${installations.join("', '")}'`,
            );
        }

        // choose the strongest
        const [chosen] = routes.toSorted(
            (left, right) =>
                ViewRoutePriority.compare(left.route.priority, right.route.priority) ||
                Ordinal.compare(left.installation, right.installation) ||
                Ordinal.compare(left.view, right.view),
        );

        // refuse an object no view shows
        if (chosen === undefined && asked === null) {
            throw ObjectError.of(
                "ROUTE_NOT_FOUND",
                `route of ${object.type} objects of '${object.scope}' not found`,
            );
        }
        // refuse a view showing no route of the object
        else if (chosen === undefined) {
            throw ObjectError.of(
                "ROUTE_NOT_FOUND",
                `route of ${object.type} objects in view '${asked}' of '${object.scope}' not found`,
            );
        }

        return chosen;
    }

    /** Read a build's declarations of a kind, refusing an unlisted build. */
    async declarations(
        build: Digest,
        kind: Kind["identity"],
        protocol?: string,
    ): Promise<graph.Declaration[]> {
        // read a build the description lists, refusing any other
        const described = await this.describe(protocol);
        const isListed = described.packages.some((each) => each.build === build);
        const reader = isListed
            ? await this.#builds().then((builds) => builds.get(build))
            : undefined;
        if (reader === undefined) {
            throw ObjectError.of("BUILD_NOT_FOUND", `build '${build}' not found`);
        }

        // keep its declarations of the kind
        const declarations = await reader.declarations();

        return declarations.filter(
            (declared) =>
                declared.kind === kind.kind && declared.kindPackageId === kind.kindPackageId,
        );
    }

    /** Describe the types a reader lacks, with those they refer to, attach and roll up. */
    types({ types, known: keys = [] }: ObjectTypeRequest = {}): ObjectDescription[] {
        // index the store's types and every type they refer to, the served ones with their attachments
        const declared = this.known.filter((declaration) => declaration instanceof ObjectType);
        const served = this.#catalog.declared;
        const byKey = new Map(
            [...declared, ...ObjectType.dependencies(declared), ...served].map((type) => [
                ObjectTypeReference.key(type.typeReference),
                type,
            ]),
        );

        // select the known types among the requested
        const loaded = ObjectTypePool.of([]);
        const known = new Set([...keys, ...loaded.objects.keys()]);
        const requested = types ?? this.#catalog.declared.map((type) => type.typeReference);
        const pending = requested.filter((reference) =>
            byKey.has(ObjectTypeReference.key(reference)),
        );

        // describe each, then its references, attachments and the types its rollups read
        const described = new Map<string, ObjectDescription>();
        for (let reference = pending.pop(); reference !== undefined; reference = pending.pop()) {
            // stop at a known type
            const key = ObjectTypeReference.key(reference);
            if (known.has(key) || described.has(key)) {
                continue;
            }
            const type = byKey.get(key);
            if (type === undefined) {
                throw ObjectError.of(
                    "TYPE_NOT_FOUND",
                    `object type ${reference.type} of '${reference.packageId}' not found`,
                );
            }

            // describe another, then go on to what it refers to
            const description = ObjectDescription.of(type);
            described.set(key, description);
            const read = [
                ...type.attachments.map(({ object }) => object),
                ...this.graph(type).withRead([type]),
            ];
            pending.push(
                ...loaded.references(description.definition),
                ...read.map((each) => each.typeReference),
            );
        }

        return [...described.values()];
    }

    /** The replica of the principal's access rows in a scope, which a predicting store follows. */
    accessReplica(scope: string): dataflow.Replica {
        return new dataflow.Replica({
            name: sync.Subscription.replicaName(ACCESS_PUBLICATION),
            scope,
            tables: decisionTables,
        });
    }

    /** Report whether a scope's rows live here: the principal's, the device's or the store's. */
    isOwn(scope: string): boolean {
        return scope === this.principal.id || scope === this.device?.id || scope === this.scope;
    }

    /** Report whether a row lives here: of the store's own partition, of a type it serves. */
    isHome(table: Table, row: Row): boolean {
        // read whether the store only copies the table's rows
        const [own] = this.partitions;
        const object = this.index.get(table);
        const isCopied =
            object === undefined ? this.database.replicates(table) : this.replicates(object);

        return own !== undefined && row["scope"] === own && !isCopied;
    }

    /** List the access replicas a predicting store follows: one per scope of replicated rows. */
    #accessEntries(shapes: readonly Shape[]): SubscriberEntry[] {
        // take each live followed scope whose shape reads replicated rows
        const scopes = [
            ...new Set(
                shapes
                    .filter(
                        ({ queries }) =>
                            queries.length === 0 ||
                            queries.some(
                                (query) => Shape.typeOf(query, this.#types).storage !== "local",
                            ),
                    )
                    .map((shape) => shape.scope),
            ),
        ].toSorted();

        // follow each scope's access rows at its home, placed in the store's scope
        return scopes.map((scope) => ({
            subscription: this.source.accessPublication.subscription({
                name: this.accessReplica(scope).name,
                scope,
                target: this.scope,
                parameters: {},
            }),
            home: scope,
        }));
    }

    /** Read the caller's access in a scope: as its home verified it, with its replica's groups. */
    async callerContext(
        scope: string,
        database: DatabaseConnection = this.database,
    ): Promise<AccessContext> {
        // read the replica table commit version when the store cache applies
        const table = sync.replica[TABLE].sqlName;
        const { commits } = database.state;
        const isWritten = database.driver.transaction?.written.has(table) === true;
        const isCacheable =
            database.state === this.database.state && !isWritten && commits.isVersioned(table);
        const version = isCacheable ? commits.versions([table])[0] : undefined;

        // reuse cached subjects at a matching commit version, else read from the replica
        const entry = version === undefined ? undefined : this.#accessSubjects.get(scope);
        let subjects: readonly Subject[];
        // reuse the cached subjects
        if (entry !== undefined && entry.version === version) {
            subjects = entry.subjects;
        }
        // read from the replica and update the cache
        else {
            subjects = await this.accessReplica(scope).subjects(database);
            if (version !== undefined) {
                this.#accessSubjects.set(scope, { version, subjects });
            }
        }
        const groups = subjects.filter((subject) => !Subject.same(subject, this.principal));

        // decide as the caller the scope's home verified, else as the principal itself
        const [verified] = await database
            .select()
            .from(replicaCaller)
            .where(eq(replicaCaller.scope, scope));
        const caller = verified?.caller ?? Caller.of(this.principal);

        return AccessContext.of({ ...caller, groups }, this.clock.now());
    }

    /** Stream the pages of a stream that opens later. */
    static async *#flatten(opening: Promise<AsyncIterable<sync.Page>>): AsyncGenerator<sync.Page> {
        yield* await opening;
    }

    /** View the store as a remote acting as a caller, as a connection does over the network. */
    asRemote(caller: Signer): ObjectRemote {
        // act as the caller, else as the one a forwarded verb names
        const callerOf = (given: Signer | undefined) =>
            AccessContext.of(Signer.caller(given ?? caller), this.clock.now());

        // trace each verb as a server call of the process, as a channel traces its own
        const trace = traceCalls("server", PROCESS_SYSTEM, this.environment);

        return {
            connection: new Observable<ObjectConnectionState>(ObjectConnectionState.online),
            stream: (subscription, signal) =>
                ObjectStore.#flatten(
                    trace(["stream"], async () =>
                        this.source.publish(
                            { ...subscription, subject: subscription.subject ?? caller.subject },
                            signal,
                        ),
                    ),
                ),
            request: (subscription) => trace(["request"], () => this.source.request(subscription)),
            apply: (subscription, pages, signer) =>
                trace(["apply"], () => this.#applyAs(subscription, pages, callerOf(signer))),
            push: (home, push) =>
                trace(["push"], () =>
                    this.#pushAs(home, push.mutations, callerOf(push.signer), {
                        ...(push.writerId === undefined ? {} : { writerId: push.writerId }),
                        ...(push.origin === undefined ? {} : { origin: push.origin }),
                        isQueued: push.isQueued,
                    }),
                ),
            search: (request) =>
                trace(["search"], () =>
                    this.search(
                        callerOf(undefined),
                        request.scope,
                        request.text,
                        SearchRequest.options(request, this.objects),
                    ),
                ),
            call: (scope, call, signer) =>
                trace(["call"], async () =>
                    schema
                        .json()
                        .parse(await this.query(callerOf(signer), this.#place(call, scope))),
                ),
            broadcast: (scope, object, event, signer) =>
                trace(["broadcast"], async () => {
                    // send an event of a type served here to its readers, else through the remote toward its home
                    const served = this.objects.some(
                        (type) =>
                            type.name === object.type &&
                            type.policy.definition.packageId === object.packageId,
                    );
                    if (served) {
                        await this.source.broadcast(scope, object, event, callerOf(signer));
                    } else {
                        const publisher = present(
                            this.subscriber?.publisher,
                            `the publisher of '${object.type}'`,
                        )(scope);
                        const remote = present(
                            ObjectRemote.is(publisher) ? publisher : undefined,
                            `the remote toward the home of '${object.type}'`,
                        );
                        await remote.broadcast(scope, object, event);
                    }
                }),
            reconnect: async () => {},
            // NOTE #Suspicious: answers any scope as this store's own, refusing none it does not serve
            describe: () => trace(["present"], () => this.describe()),
            caller: () => trace(["caller"], async () => Signer.caller(caller)),
            declarations: (_scope, build, kind) =>
                trace(["declarations"], () => this.declarations(build, kind)),
            types: (_scope, request) => trace(["types"], async () => this.types(request)),
        };
    }

    /** Read the scope a principal's store serves: an installation's scope, else the principal. */
    static #scopeOf(subject: Subject): string {
        return principal.installation.is(subject) ? subject.scope : subject.id;
    }

    /** Read the partition a store serves inside its space, absent for the space itself or none. */
    #partitionOf(): string | undefined {
        const [own] = this.partitions;

        return own === this.space ? undefined : own;
    }

    /** Open a method store's journal with its call key, refusing a call key without methods. */
    static #journalOf(
        catalog: Pick<Catalog, "isServing" | "hasMethods">,
        options: Pick<ObjectStoreOptions, "callKey" | "environment" | "events">,
    ): Journal | undefined {
        // require the call key and the event log recording the calls of a store serving methods, refusing them without any
        const { callKey, events } = options;
        const { isServing } = catalog;
        if (isServing && callKey === undefined) {
            throw new TypeError("a store with methods needs the call key of its journal");
        } else if (isServing && (events === undefined || !events.has(Journal.kind))) {
            throw new TypeError("a store with methods needs an event log for its calls");
        } else if (!catalog.hasMethods && callKey !== undefined) {
            throw new TypeError("a store without methods has no journal and no call key");
        }

        return callKey === undefined || events === undefined
            ? undefined
            : new Journal(events.database, callKey, { events, environment: options.environment });
    }

    /** The scope the store's database is home to: its partition, its space, else its principal. */
    get scope(): string {
        return this.partitions[0] ?? ObjectStore.#scopeOf(this.principal);
    }

    /** The partition the store's database is home to: its partition, its space, or the universe. */
    get home(): string | undefined {
        return (
            this.#partitionOf() ??
            this.space ??
            (universe.is(this.principal) ? Scope.universe.id : undefined)
        );
    }

    /** The space the store serves, absent for a machine's or the universe's store. */
    get space(): string | undefined {
        // a space's store serves the space, an isolated installation's store its installation's space
        const { principal: self } = this;
        if (principal.space.is(self)) {
            return self.id;
        } else if (principal.installation.is(self)) {
            return self.scope;
        }

        return undefined;
    }

    /** Act as what serves a type: its installation, else the scope whose own package it is. */
    as(object: ObjectType, now = this.clock.now()): AccessContext {
        // require the type served here
        const { server } = this.implementation(object);
        const subject =
            server !== undefined
                ? principal.installation.reference(server.scope, server.installation)
                : this.principal;

        return AccessContext.of(Caller.of(subject), now);
    }

    /** Act as a user or an agent the acting principal may impersonate, as the universe decides. */
    async impersonate(acting: Subject, subject: Subject, now: number): Promise<AccessContext> {
        // refuse a store without a universe to decide
        if (this.#impersonate === undefined) {
            throw new TypeError(
                `impersonation of ${subject.type} '${subject.id}' needs a universe`,
            );
        }

        return AccessContext.of(await this.#impersonate(acting, subject), now);
    }

    /** The event log with the store's calls and events, failing for a store without methods. */
    get events(): EventStore {
        return this.journal.events;
    }

    /** Read the journal of executed mutations, failing for a store serving no methods. */
    get journal(): Journal {
        if (this.#journal === undefined) {
            throw new TypeError("a store without methods has no journal");
        }

        return this.#journal;
    }

    /** Serve a package's served objects. */
    implement(
        handle: Package,
        routed: readonly ObjectType[],
    ): PackageHandler & { readonly objects: ObjectStore } {
        return {
            objects: this,
            package: handle,
            access: this.access,
            audit: AuditRecorder.procedure((call) =>
                this.audit(
                    this.#procedureScope(call, routed) ?? Scope.universe.id,
                    ObjectStore.#requestCaller(call.request),
                    { package: PackageVersion.of(handle), requestId: call.request.requestId },
                ),
            ),
            ready: (signal, health) => this.ready(signal, health),
            router: () => this.router(routed),
            connections: { store: this.procedures() },
        };
    }

    /** Follow a shape as the store for a time, renewing it past half its time, then wait for it. */
    async acquire(shape: Shape, ttl: Duration, signal?: AbortSignal): Promise<void> {
        // read when the store's own follow lapses
        const row = this.#followerRow(STORE_FOLLOWER, shape);
        const [current] = await this.database
            .select({ expiresAt: shapeFollower.expiresAt })
            .from(shapeFollower)
            .where(ObjectStore.#isFollower(row));

        // renew it past half its time
        const now = this.clock.now();
        const milliseconds = Duration.milliseconds(ttl);
        const lapses = current?.expiresAt ?? undefined;
        if (lapses === undefined || lapses - now < milliseconds / 2) {
            await this.#writeFollowers([row], now + milliseconds);
        }

        // wait for the replica to follow it, asking a source that refused its scope again
        await this.sink.resume(shape.scope);
        await this.waitSynced(shape, signal);
    }

    /** Wait until the replicas follow a shape's queries. */
    async waitSynced(shape: Shape, signal?: AbortSignal): Promise<void> {
        // wait for the synced replicas
        const subject = this.#follower(shape.subject);
        const read = {
            scope: shape.scope,
            queries: shape.queries,
            ...(subject === undefined ? {} : { subject }),
        };
        const timeout = this.clock.timeout(ACQUIRE_MILLISECONDS);
        const until = signal === undefined ? timeout : AbortSignal.any([signal, timeout]);
        await Shape.ready(this.database, read, this.#types, until).catch((error: unknown) => {
            // rethrow a failure or abort
            if (!timeout.aborted) {
                throw error;
            }
            signal?.throwIfAborted();

            // refuse a replica still syncing
            throw ObjectError.of(
                "REPLICA_UNAVAILABLE",
                `replica of '${shape.scope}' is unavailable: still syncing`,
                { retryAfter: REPLICA_RETRY_MILLISECONDS, cause: error },
            );
        });
    }

    /** Follow some shapes for a follower until it unfollows them. */
    async follow(follower: string, shapes: readonly Shape[]): Promise<void> {
        // write the follower
        const rows = shapes.map((shape) => this.#followerRow(follower, shape));
        await this.#writeFollowers(rows, null);

        // ask each source that refused one of their scopes again
        for (const scope of new Set(shapes.map((shape) => shape.scope))) {
            await this.sink.resume(scope);
        }
    }

    /** Unfollow a follower's shapes, which stay followed for a time to live. */
    async unfollow(follower: string, shapes: readonly Shape[], ttl: Duration): Promise<void> {
        const rows = shapes.map((shape) => this.#followerRow(follower, shape));
        const expiresAt = this.clock.now() + Duration.milliseconds(ttl);
        await this.#writeFollowers(rows, expiresAt);
    }

    /** Move the open followers of a prefix onto one follower for a time to live. */
    async retireFollowers(prefix: string, follower: string, ttl: Duration): Promise<void> {
        // read the open followers of the prefix
        const rows = (await this.database.snapshot().read(shapeFollower).findMany()).filter(
            (row) => row.follower.startsWith(prefix) && row.expiresAt === null,
        );
        if (rows.length === 0) {
            return;
        }

        // replace them by one resting row for each shape
        const expiresAt = this.clock.now() + Duration.milliseconds(ttl);
        const resting = new Map<string, Select<typeof shapeFollower>>();
        for (const row of rows) {
            const key = `${row.scope}\0${row.queries}\0${row.subject}`;
            resting.set(key, {
                scope: row.scope,
                queries: row.queries,
                subject: row.subject,
                follower,
                expiresAt,
            });
        }
        const openFollowers = [...new Set(rows.map((row) => row.follower))];
        await this.database.transaction(async (transaction) => {
            await transaction
                .delete(shapeFollower)
                .where(
                    and(
                        inArray(shapeFollower.follower, openFollowers),
                        isNull(shapeFollower.expiresAt),
                    ),
                );
            await transaction
                .insert(shapeFollower)
                .values([...resting.values()])
                .onConflictDoUpdate({
                    target: [
                        shapeFollower.scope,
                        shapeFollower.queries,
                        shapeFollower.subject,
                        shapeFollower.follower,
                    ],
                    set: { expiresAt },
                });
        });
    }

    /** List the shapes' followers, with their expiries. */
    async followers(): Promise<
        (Shape & { readonly follower: string; readonly expiresAt: number | null })[]
    > {
        const rows = await this.database
            .snapshot()
            .read(shapeFollower)
            .findMany({ orderBy: { follower: "asc" } });

        return rows.map((row) => ({
            ...ObjectStore.#shapeOf(row),
            follower: row.follower,
            expiresAt: row.expiresAt,
        }));
    }

    /** Read the shape a follower row keeps. */
    static #shapeOf(
        row: Pick<Select<typeof shapeFollower>, "scope" | "queries" | "subject">,
    ): Shape {
        return {
            scope: row.scope,
            queries: ObjectStore.#queries(row.queries),
            subject: Subject.parse(JSON.parse(row.subject)),
        };
    }

    /** Parse the queries a follower row keeps. */
    static #queries(text: string): ObjectQueryInput[] {
        return schema.array(ObjectQueryInput).parse(JSON.parse(text));
    }

    /** Read a follower's row of a shape, read as the store's principal when it names none. */
    #followerRow(follower: string, shape: Shape): Omit<Select<typeof shapeFollower>, "expiresAt"> {
        return {
            scope: shape.scope,
            queries: canonicalize(shape.queries),
            subject: canonicalize(shape.subject ?? this.principal),
            follower,
        };
    }

    /** Write followers' expiry, or open them, batching concurrent calls into one transaction. */
    async #writeFollowers(
        rows: readonly Omit<Select<typeof shapeFollower>, "expiresAt">[],
        expiresAt: number | null,
    ): Promise<void> {
        if (rows.length === 0) {
            return;
        }

        // enqueue this batch and schedule one microtask flush when idle
        const { promise, resolve, reject } = Promise.withResolvers<void>();
        this.#pendingFollowers.push({
            rows: rows.map((row) => ({ ...row, expiresAt })),
            resolve,
            reject,
        });
        if (!this.#isFlushingFollowers) {
            this.#isFlushingFollowers = true;
            queueMicrotask(() => {
                this.#flushFollowers().catch(() => undefined);
            });
        }

        return await promise;
    }

    /** Commit every queued follower batch together in one transaction until the queue empties. */
    async #flushFollowers(): Promise<void> {
        // drain and commit batches until no more arrived while committing
        try {
            while (this.#pendingFollowers.length > 0) {
                const batch = this.#pendingFollowers.splice(0);
                try {
                    // keep the latest expiry per follower key, then group by expiry for bulk upsert
                    const latest = new Map<string, Select<typeof shapeFollower>>();
                    for (const entry of batch) {
                        for (const row of entry.rows) {
                            const key = `${row.scope}\0${row.queries}\0${row.subject}\0${row.follower}`;
                            latest.set(key, row);
                        }
                    }

                    // write every changed expiry group in one database transaction, skipping unchanged open rows
                    const openFollowers = [
                        ...new Set(
                            [...latest.values()]
                                .filter((row) => row.expiresAt === null)
                                .map((row) => row.follower),
                        ),
                    ];
                    await this.database.transaction(async (transaction) => {
                        // read existing open rows inside the transaction so concurrent drops are never missed
                        const existing =
                            openFollowers.length === 0
                                ? []
                                : await transaction
                                      .snapshot()
                                      .read(shapeFollower)
                                      .findMany({ where: { follower: { in: openFollowers } } });
                        const current = new Set(
                            existing
                                .filter((row) => row.expiresAt === null)
                                .map(
                                    (row) =>
                                        `${row.scope}\0${row.queries}\0${row.subject}\0${row.follower}`,
                                ),
                        );

                        // group changed rows by expiry and upsert them together
                        const grouped = new Map<number | null, Select<typeof shapeFollower>[]>();
                        for (const [key, row] of latest) {
                            if (row.expiresAt === null && current.has(key)) {
                                continue;
                            }
                            const group = grouped.get(row.expiresAt);
                            if (group === undefined) {
                                grouped.set(row.expiresAt, [row]);
                            } else {
                                group.push(row);
                            }
                        }
                        for (const [expiresAt, values] of grouped) {
                            await transaction
                                .insert(shapeFollower)
                                .values(values)
                                .onConflictDoUpdate({
                                    target: [
                                        shapeFollower.scope,
                                        shapeFollower.queries,
                                        shapeFollower.subject,
                                        shapeFollower.follower,
                                    ],
                                    set: { expiresAt },
                                })
                                .execute();
                        }
                    });
                    for (const entry of batch) {
                        entry.resolve();
                    }
                } catch (error: unknown) {
                    for (const entry of batch) {
                        entry.reject(error);
                    }
                }
            }
        } finally {
            this.#isFlushingFollowers = false;
        }
    }

    /** Match a follower's row. */
    static #isFollower(row: Omit<Select<typeof shapeFollower>, "expiresAt">): SQL<boolean> {
        return and(
            eq(shapeFollower.scope, row.scope),
            eq(shapeFollower.queries, row.queries),
            eq(shapeFollower.subject, row.subject),
            eq(shapeFollower.follower, row.follower),
        );
    }

    /** Listen to the refusals of the followed replicas' sources, until the returned stop. */
    listenRefusals(listener: (error: unknown, scope: string) => void): () => void {
        this.#refusals.add(listener);

        return () => this.#refusals.delete(listener);
    }

    /** Report whether a caller may answer approvals: a person directly, or Home for them. */
    async canApprove(caller: AccessContext): Promise<boolean> {
        // allow a person acting directly
        const { actors, grants, credential } = caller;
        if (actors.length === 0) {
            return true;
        }

        // ask for the one installation of a request, under the one grant of its person
        const isRequested = credential !== undefined && grants.length === 1 && actors.length === 1;

        return isRequested && (await this.#canApprove?.(caller)) === true;
    }

    /** Report the refusal of a scope's replica to the listeners. */
    refuse(error: unknown, scope: string): void {
        for (const listener of this.#refusals) {
            listener(error, scope);
        }
    }

    /** Relay every event the followed replicas bring to a listener until stopped. */
    relay(listener: (broadcasts: readonly sync.Broadcast[]) => void): () => void {
        this.#relays.add(listener);

        return () => this.#relays.delete(listener);
    }

    /** Listen to the events a followed replica brings for a topic, until the returned stop. */
    listen(topic: string, listener: (event: JsonValue) => void): () => void {
        // add the listener to the topic's, removing the topic with its last one
        const listeners = this.#listeners.get(topic) ?? new Set();
        listeners.add(listener);
        this.#listeners.set(topic, listeners);

        return () => {
            listeners.delete(listener);
            if (listeners.size === 0) {
                this.#listeners.delete(topic);
            }
        };
    }

    /** Take a followed page: its mutation outcomes and events, compacting the log when due. */
    async receive(page: sync.Page): Promise<void> {
        // end this node's mutations its source queued and its homes ran
        if (page.outcomes !== undefined && page.outcomes.length > 0) {
            await this.outbox?.receive(page.outcomes);
        }

        // deliver the events to their topics' listeners and the relays
        const broadcasts = page.broadcasts ?? [];
        for (const { topic, event } of broadcasts) {
            for (const listener of this.#listeners.get(topic) ?? []) {
                listener(event);
            }
        }
        if (broadcasts.length > 0) {
            for (const relay of this.#relays) {
                relay(broadcasts);
            }
        }

        // compact the log by its retention
        if (this.#retention !== undefined) {
            this.#compactionDue = await this.database.log.compactIfDue(
                this.#retention,
                this.#compactionDue,
                this.clock.now(),
            );
        }
    }

    /** Wait for the replicas gating readiness, checked once for all packages, or until stopped. */
    async #waitReady(signal: AbortSignal, health?: Health): Promise<void> {
        // report what the shared check waits for on the server's health
        if (health !== undefined) {
            this.#waiting.add(health);
        }

        // share one check of the replicas
        try {
            for (;;) {
                const readiness = (this.#readiness ??= this.#check(signal));
                try {
                    await abortable(readiness.wait, signal);

                    return;
                } catch (error) {
                    // check again after the checking server stopped
                    if (error !== readiness.signal.reason || readiness.signal === signal) {
                        throw error;
                    }
                }
            }
        } finally {
            if (health !== undefined) {
                this.#waiting.delete(health);
            }
        }
    }

    /** Check the replicas once for every server that waits, and again after a failure. */
    #check(signal: AbortSignal): { readonly wait: Promise<void>; readonly signal: AbortSignal } {
        const readiness = { wait: this.#ready(signal), signal };
        readiness.wait.catch(() => {
            if (this.#readiness === readiness) {
                this.#readiness = undefined;
            }
        });

        return readiness;
    }

    /** Wait until the store's replicas synced and its scope's row exists. */
    async ready(signal: AbortSignal, health?: Health): Promise<void> {
        // wait for the replicas a subscriber gates on
        if (this.subscriber !== undefined) {
            await this.#waitReady(signal, health);
        }

        // report the wait for the scope's row on the server's health
        if (health !== undefined) {
            this.#waiting.add(health);
        }

        // wait for the scope's row
        try {
            await this.#waitLive(async () => {
                // pass a store without a chain
                const view = this.database.snapshot();
                if ((await this.chain(view)) === undefined) {
                    return undefined;
                }

                // require the row
                const isScoped = (await Scope.chains(view, [this.scope])).has(this.scope);

                return isScoped ? undefined : `the scope ${this.scope} is not recorded yet`;
            }, signal);
        } finally {
            if (health !== undefined) {
                this.#waiting.delete(health);
            }
        }
    }

    /** Wait until each gating replica synced once, as its persisted position states. */
    async #ready(signal: AbortSignal): Promise<void> {
        await this.#waitLive(async () => {
            // wait for a pending chain, whose replicas the store lists once it is known
            const { database } = this;
            const chain = await this.chain(database.snapshot());
            if (chain?.kind === "pending") {
                return `the chain of ${this.scope} is pending`;
            }

            // wait for the replicated chain rows
            if (chain !== undefined) {
                const replicated = chain.kind === "home" ? chain.parent : this.scope;
                const view = database.snapshot();
                if (!(await Scope.chains(view, [replicated])).has(replicated)) {
                    return `the chain of ${replicated} has not replicated yet`;
                }
            }

            // require each gating replica synced at its current subscription
            const replicas = new sync.ReplicaSet(database);
            for (const subscription of await this.sink.gates()) {
                const { name, scope } = subscription;
                if (!(await replicas.isSynced(name, scope))) {
                    return `the replica ${name} of ${scope} has not synced`;
                } else if (!(await replicas.isCurrent(subscription))) {
                    return `the replica ${name} of ${scope} is not current`;
                }
            }

            return undefined;
        }, signal);
    }

    /** Check now and after each replica record, scope row or liveness change, until it passes. */
    async #waitLive(check: () => Promise<string | undefined>, signal: AbortSignal): Promise<void> {
        // check until passed
        const { database } = this;
        const records = new Set(
            [...sync.replicaRecordTables, Scope.table].map((table) => table[TABLE].sqlName),
        );
        while (!signal.aborted) {
            // watch liveness from before the check, so no change passes unseen
            const changed = new AbortController();
            const unwatch = database.tracker.watchMarked(() => changed.abort());
            const { generation } = database.state.commits;
            try {
                const reason = await check();
                if (reason === undefined) {
                    return;
                }
                for (const health of this.#waiting) {
                    health.set("starting", reason);
                }

                // wait for a replica record or scope row commit, or a liveness change
                const waking = AbortSignal.any([signal, changed.signal]);
                await database.log
                    .waitUntil(
                        async (committed) => [...committed].some((table) => records.has(table)),
                        waking,
                        { generation },
                    )
                    .catch((error: unknown) => {
                        if (error !== changed.signal.reason) {
                            throw error;
                        }
                    });
            } finally {
                unwatch();
            }
        }
        signal.throwIfAborted();
    }

    /** The server access deciding the served objects. */
    get access(): ServerAccess {
        return {
            authorizer: this.authorizer,
            database: this.database,
            environment: this.environment,
            within: (subject, view) => this.source.within(subject, view),
        };
    }

    /** Route the served objects' methods, or some of them. */
    router(types: readonly ObjectType[] = this.#catalog.declared): ObjectRouter {
        // route each object under its key, which its package's handle makes unique
        const routers: Record<string, Router<ProcedureRouter, RequestContext>> = {};
        for (const object of types) {
            routers[object.key] = this.#route(object);
        }

        return routers;
    }

    /** Route an object's methods to the call pipeline. */
    #route(object: ObjectType): Record<string, Router<ProcedureRouter, RequestContext>> {
        // bind each method's cached procedure to the call pipeline
        const routes: Record<string, Router<ProcedureRouter, RequestContext>> = {};
        for (const [name, procedure] of Object.entries(object.callable)) {
            routes[name] = implement(procedure)
                .$context<RequestContext>()
                .handler(({ input, context }) => this.#answer(object, name, input, context));
        }

        return routes;
    }

    /** The store's cached connection procedures router, shared across served packages. */
    #storeProcedures: Router<ObjectStoreProcedures, RequestContext> | undefined;

    /** Route the store procedures a connection calls. */
    procedures(): Router<ObjectStoreProcedures, RequestContext> {
        // reuse the store's connection procedures across all served packages
        if (this.#storeProcedures !== undefined) {
            return this.#storeProcedures;
        }
        const store = implement(objectStoreProcedures).$context<RequestContext>();
        const { source } = this;

        // build the store's connection router once
        this.#storeProcedures = store.router({
            push: store.push.handler(async ({ input, context }) => {
                // refuse a called type outside the protocol the caller connected through
                for (const call of input.mutations.flatMap((mutation) => mutation.calls)) {
                    this.requireProtocolType(context, call.type);
                }

                // refuse a push of a caller reading alone, forwarded or not
                ObjectStore.#requireWrite(context, input.scope);

                // enter the scope, unless every mutation goes elsewhere
                const isForwarded = (
                    await Promise.all(
                        input.mutations.map((mutation) => this.#isForwarded(mutation)),
                    )
                ).every(Boolean);
                if (!isForwarded) {
                    await this.enter(context, input.scope, true);
                }

                return this.#pushAs(input.scope, input.mutations, context.access(input.scope), {
                    ...(input.writerId === undefined ? {} : { writerId: input.writerId }),
                    ...(input.origin === undefined ? {} : { origin: input.origin }),
                    isQueued: input.isQueued,
                });
            }),
            watermark: store.watermark.handler(async ({ input, context }) => {
                // read the scope's watermark once its replicas have the homes' commits
                await this.enter(context, input.scope, false);
                await this.#waitHomes(context, input.scope, input.homes);

                return await this.watermark(input.scope);
            }),
            call: store.call.handler(async ({ input, context }) => {
                // read in the given scope
                const {
                    object,
                    name,
                    input: called,
                } = this.#resolve(input.call, false, CallSite.of(context.access(input.scope)));
                this.requireProtocolType(context, object.typeReference);
                this.#requireReadScope(object, name, called, input.scope);

                return await this.#answer(object, name, called, context);
            }),
            watch: store.watch.handler(async ({ input, context }) => {
                // read the call in the given scope
                const {
                    object,
                    name,
                    input: called,
                } = this.#resolve(input.call, false, CallSite.of(context.access(input.scope)));
                this.requireProtocolType(context, object.typeReference);
                this.#requireReadScope(object, name, called, input.scope);

                return await this.#watch(object, name, called, context);
            }),
            search: store.search.handler(async ({ input, context }) => {
                // enter the scope, refusing a type outside the caller's protocol
                await this.enter(context, input.scope, false);
                for (const reference of input.types ?? []) {
                    this.requireProtocolType(context, reference);
                }
                const options = SearchRequest.options(input, this.objects);

                return await this.search(
                    context.access(input.scope),
                    input.scope,
                    input.text,
                    options,
                );
            }),
            check: store.check.handler(async ({ input, context }) => {
                // enter the scope, refusing a type outside the caller's protocol
                await this.enter(context, input.scope, false);
                this.requireProtocolType(context, input.object);

                return await this.check(context.access(input.scope), input);
            }),
            broadcast: store.broadcast.handler(async ({ input, context }) => {
                // refuse a type outside the caller's protocol, and a caller reading alone
                this.requireProtocolType(context, input.object);
                ObjectStore.#requireWrite(context, input.scope);

                // send as the request's caller, in the scope it entered
                await this.enter(context, input.scope, false);
                await this.source.broadcast(
                    input.scope,
                    input.object,
                    input.event,
                    context.access(input.scope),
                );

                return {};
            }),
            stream: store.stream.handler(async function* ({ input, context }) {
                // send each page in messages within the size limits, the first with the packages
                let isFirst = true;
                for await (const page of source.relay(input, context)) {
                    for (const message of sync.Page.split(page)) {
                        yield isFirst ? { ...message, packages: source.packages(input) } : message;
                        isFirst = false;
                    }
                }
            }),
            apply: store.apply.handler(async ({ input, context }) => {
                // publish as the request's caller, refusing one reading alone
                const { subscription, pages } = input;
                ObjectStore.#requireWrite(context, subscription.target);

                return await this.#applyAs(subscription, pages, context.access(subscription.scope));
            }),
            request: store.request.handler(async ({ input, context }) => {
                // record the caller's request of its own stream
                await this.source.requestFrom(input.subscription, context);

                return {};
            }),
            caller: store.caller.handler(
                // answer the caller this request verified, an anonymous one without
                async ({ context }) =>
                    Caller.schema.parse(context.authentication?.caller ?? Caller.anonymous()),
            ),
            describe: store.describe.handler(async ({ input, context }) => {
                // describe the packages, a protocol's alone to a caller connected through it, unless unchanged
                const described = await this.describe(this.#protocol(context));

                return input.digest === described.digest
                    ? { kind: "current" as const }
                    : { kind: "changed" as const, description: described };
            }),
            declarations: store.declarations.handler(async ({ input, context }) => {
                // answer the build's declarations of the asked kind
                const { build, ...kind } = input;

                return {
                    declarations: await this.declarations(build, kind, this.#protocol(context)),
                };
            }),
            types: store.types.handler(({ input, context }) => {
                // describe every type, or a protocol's alone to a caller connected through it
                const protocol = this.#protocol(context);
                if (protocol === undefined) {
                    return { objects: this.types(input) };
                }
                const reached = (
                    input.types ?? this.#catalog.declared.map((type) => type.typeReference)
                ).filter((type) => type.packageId === protocol);

                return { objects: this.types({ ...input, types: reached }) };
            }),
            resolve: store.resolve.handler(async ({ input, context }) => {
                const [first, ...rest] = input.path;
                const path: [string, ...string[]] = [
                    present(first, "the path's first segment"),
                    ...rest,
                ];

                return await this.resolve(input.scope, path, input.state, context);
            }),
            page: store.page.handler(
                async ({ input, context }) => await this.page(input.scope, input.location, context),
            ),
            address: store.address.handler(
                async ({ input, context }) =>
                    await this.address(input.scope, input.location, context),
            ),
        });

        return this.#storeProcedures;
    }

    /** Read the protocol a request connected through, absent for a served package's own. */
    #protocol(context: RequestContext): string | undefined {
        const isProtocol = this.#catalog.served.some((entry) =>
            entry.package.protocols.some((protocol) => protocol.id === context.audience),
        );

        return isProtocol ? context.audience : undefined;
    }

    /** Refuse a type outside the protocol a request connected through. */
    requireProtocolType(
        context: RequestContext,
        type: Pick<ObjectTypeReference, "packageId" | "type">,
    ): void {
        const protocol = this.#protocol(context);
        if (protocol !== undefined && type.packageId !== protocol) {
            throw ObjectError.of(
                "TYPE_NOT_FOUND",
                `type '${type.packageId}/${type.type}' not found`,
            );
        }
    }

    /** Refuse a subscription outside the protocol a request connected through. */
    requireProtocolSubscription(context: RequestContext, subscription: sync.Subscription): void {
        // follow a protocol's types through named queries of them alone
        if (this.#protocol(context) === undefined) {
            return;
        }
        const queries =
            subscription.publication === DURABLE_PUBLICATION
                ? DurableParameters.parse(subscription.parameters).queries
                : undefined;
        if (queries === undefined) {
            throw ObjectError.of(
                "PUBLICATION_NOT_FOUND",
                `publication '${subscription.publication}' not found`,
            );
        }
        for (const query of Object.values(queries)) {
            this.requireProtocolType(context, { packageId: query.package, type: query.object });
        }
    }

    /** Read a request's caller for its audit: anonymous when its credential failed. */
    static #requestCaller(context: RequestContext): AccessContext {
        return context.authenticationError === undefined
            ? context.access()
            : AccessContext.of(Caller.anonymous(), context.clock.now());
    }

    /** Read a call's scope with the wildcard as the store's own. */
    #readScope(object: ObjectType, name: string, input: JsonObject): string {
        // read the named scope
        const scope = object.readScope(name, input);
        if (scope !== EVERY_SCOPE) {
            return scope;
        }

        // refuse the wildcard outside a list
        if (name !== LIST_METHOD) {
            throw ObjectError.of(
                "SCOPE_INVALID",
                `scope '${EVERY_SCOPE}' of '${object.name}.${name}' is invalid: must be a list`,
            );
        }

        return this.scope;
    }

    /** Require a call to read a requested scope, the store's own for a list of every scope. */
    #requireReadScope(object: ObjectType, name: string, input: JsonObject, scope: string): void {
        const requested = scope === EVERY_SCOPE ? this.scope : scope;
        if (this.#readScope(object, name, input) !== requested) {
            throw ObjectError.of(
                "SCOPE_INVALID",
                `scope '${scope}' is invalid: '${object.name}.${name}' reads another scope`,
            );
        }
    }

    /** Read the scope of a call the store knows, none for a type or a method it lacks. */
    #readCallScope(call: sync.Call): string | undefined {
        const object = this.typeOf(call);

        return object?.hasMethod(call.method) === true
            ? this.#readScope(object, call.method, call.input)
            : undefined;
    }

    /** Answer one routed procedure as its request's caller. */
    async #answer(
        object: ObjectType,
        name: string,
        input: JsonObject,
        context: RequestContext,
    ): Promise<unknown> {
        // split off the request's identifier or the writer, and enter the call's scope as the request's caller
        const method = object.method(name);
        const isEphemeral = object.storage === "ephemeral";
        const { [isEphemeral ? "writerId" : "requestId"]: named, ...rest } = input;
        const scope = this.#readScope(object, name, rest);
        await this.enter(context, scope, method.mutates);
        const caller = context.access(scope);

        // stream values over an event iterator, else read through a query
        const call = object.call(name, rest);
        if (method.isStreaming === true) {
            return await this.#stream(caller, call, context.signal);
        }
        if (!method.mutates) {
            return this.query(caller, call);
        }

        // write through a single-call mutation and report its watermark in the written scope
        const { observed } = context;
        const after = context.bookmark.watermarks;
        const [written] = isEphemeral
            ? await this.mutate(
                  caller,
                  { id: RequestId.create(this.environment), calls: [call] },
                  { writerId: WriterId.parse(named), observed, after },
              )
            : await this.mutate(
                  caller,
                  { id: schema.string().parse(named), calls: [call] },
                  { observed, after },
              );
        observed.observe(await this.watermark(scope));

        return written;
    }

    /** Read through a method as a caller in a read-only transaction, recording audited reads. */
    async query<Result>(
        caller: AccessContext,
        call: sync.Call<Result>,
        site: CallSite = CallSite.of(caller),
        options: QueryOptions = {},
    ): Promise<Result> {
        // read untyped in a span, then type the answer
        const { home } = options;
        const callable =
            home === undefined ? this.#callable(call, false, this.replicas) : [home.object];
        const attributes = {
            "destack.object.type": call.type.type,
            "destack.object.method": call.method,
        };
        const answer = await this.instruments.span(
            "destack.object.query",
            attributes,
            () =>
                this.#query(caller, call, site, options).catch(async (error: unknown) => {
                    throw await this.#retryable(error);
                }),
            { duration: { attributes } },
        );
        const isLocal = this.objects.some((served) => served.isTypeOf(call.type));
        const [result] = MethodCall.results(callable, [call], [answer], isLocal);

        return result;
    }

    /** Turn a denial into unavailable while the outside chains' access rows still sync. */
    async #retryable(error: unknown): Promise<unknown> {
        // pass on anything but a denial
        if (AuditRecorder.outcome(error).kind !== "denied") {
            return error;
        }

        // pass on a denial once the outside chains synced at their current subscription
        const outside = await this.sink.outside(this.database.snapshot());
        const replicas = new sync.ReplicaSet(this.database);
        const isDecided =
            outside === undefined ||
            ((await replicas.isCurrent(outside)) &&
                (await replicas.isSynced(outside.name, outside.scope)));
        if (isDecided) {
            return error;
        }

        return ObjectError.of(
            "REPLICA_UNAVAILABLE",
            `access of '${this.scope}' is unavailable: its outside chains are syncing`,
            { cause: error, retryAfter: REPLICA_RETRY_MILLISECONDS },
        );
    }

    /** Read through a method as a caller, answering its untyped result. */
    async #query(
        caller: AccessContext,
        call: sync.Call,
        site: CallSite,
        options: QueryOptions,
    ): Promise<unknown> {
        // ask the given home, unless this store is it
        const { home: given } = options;
        if (given !== undefined && given.scope !== this.scope) {
            const remote = (await this.#home(given.scope)) ?? this.subscriber?.remote;
            if (remote === undefined) {
                throw ObjectError.of(
                    "HOME_HANDLER_REQUIRED",
                    `home of '${given.scope}' for '${sync.Call.label(call)}' is required`,
                );
            }

            return remote.call(given.scope, call, Signer.of(caller));
        }

        // ask a query of an outside type at its home
        const found = this.typeOf(call);
        const at = this.#readCallScope(call);
        const isServed = found !== undefined && this.objects.some((served) => served.same(found));
        const home = isServed || at === undefined ? undefined : await this.#home(at);
        if (home !== undefined && at !== undefined) {
            return home.call(at, call, Signer.of(caller));
        }

        // resolve the call, reading only a method the caller's grant allows
        const { object, name, input } = this.#resolve(call, false, site);
        const method = object.method(name);
        const scope = this.#readScope(object, name, input);
        await this.#limit([{ object, name, input }], scope, caller);

        // refuse joining a durable transaction for objects living elsewhere
        if (options.transaction !== undefined && object.storage !== "durable") {
            throw new TypeError(
                `${object.storage} ${object.name} objects cannot join a durable transaction`,
            );
        }
        const database = await this.#databaseOf(object, scope);
        const read = async () => {
            // skip prepare, commit and settle for reads without prepared external work
            if (method.prepared === undefined) {
                return readIn(undefined);
            }

            // prepare on the served type, then read, commit and settle
            const prepared = await this.#prepare(
                [{ object: this.served(object), name, input }],
                scope,
                caller,
                RequestId.create(this.environment),
            );
            try {
                const value = await readIn(prepared[0]);
                await this.#commit(this.database, prepared);

                return value;
            } finally {
                await this.#settle(ObjectStore.#settlementsOf(prepared));
            }
        };
        const readIn = async (prepared: Prepared) => {
            // read over the joined transaction or one that never commits, allowing the caller against the durable database
            const reading = options.transaction ?? Transaction.reading(database);
            const authorizing =
                object.storage === "durable" ? reading : Transaction.reading(this.database);
            const authorization = await this.authorizeHere(authorizing, scope, caller, {
                calls: [{ object, name }],
            });

            return this.#execute(reading, authorization, object, name, input, caller, {
                prepared,
            });
        };

        // read unaudited objects directly
        if (!object.isReadAudited && method.isAudited !== true && !this.isAccessAudited) {
            return read();
        }

        // audit one object, or the scope's collection
        const recorder = this.audit(scope, caller, { package: this.#implementing(object) });
        const { action, values } = object.auditCall(name, input, scope);
        const details = method.audit?.details;

        // record external work as an attempt and its result
        if (method.isAudited === true) {
            return recorder.attempt(action, values, read);
        }
        // record a read as one access event, with the details of its result
        else {
            return recorder.read(action, values, read, details && ObjectStore.#detailsOf(details));
        }
    }

    /** Stream a call's values until aborted. */
    async #watch(
        object: ObjectType,
        name: string,
        raw: unknown,
        context: RequestContext,
    ): Promise<AsyncGenerator> {
        // refuse a method that does not stream
        if (object.method(name).isStreaming !== true) {
            throw ObjectError.of(
                "METHOD_INVALID",
                `watch of '${object.name}.${name}' is invalid: must use a replica`,
            );
        }

        // stream the method's values
        const input = schema.jsonObject().parse(raw);
        const scope = this.#readScope(object, name, input);
        await this.enter(context, scope, false);

        return await this.#stream(context.access(scope), object.call(name, input), context.signal);
    }

    /** Stream values from a streaming method until it completes or the caller disconnects. */
    async #stream(
        caller: AccessContext,
        call: sync.Call,
        signal: AbortSignal,
    ): Promise<AsyncGenerator> {
        // resolve the call, check limits, authorize, and load any target row before streaming
        const { object, name, input } = this.#resolve(call, false, CallSite.of(caller));
        const scope = this.#readScope(object, name, input);
        await this.#limit([{ object, name, input }], scope, caller);
        const database = await this.#databaseOf(object, scope);
        const reading = Transaction.reading(database);
        const authorizing =
            object.storage === "durable" ? reading : Transaction.reading(this.database);
        const authorization = await this.authorizeHere(authorizing, scope, caller, {
            calls: [{ object, name }],
        });
        const { context, method } = await this.#context(
            reading,
            authorization,
            this.served(object),
            name,
            input,
            caller,
            {},
        ).catch(async (error: unknown) => {
            throw await this.#conceal(authorization, caller, undefined, error);
        });

        // authorize and invoke the streaming handler with the request's abort signal
        const called = context.with({
            location: { ...context.execution, signal },
            run: this.#invoker(reading, context, context.execution.callId, {}),
        });
        let stream: unknown;
        try {
            await method.authorize?.(called);
            stream = Method.invoke(method, called);
        } catch (error) {
            throw await this.#conceal(authorization, caller, called.target, error);
        }

        // yield every value redacted and encoded until the stream ends or the caller aborts
        if (!isAsyncIterable(stream)) {
            throw new TypeError(`'${object.name}.${name}' did not return an async iterable`);
        }
        const encode = (value: unknown) =>
            this.#format(called.snapshot, authorization, object, called, value);

        return (async function* () {
            try {
                for await (const value of stream) {
                    if (signal.aborted) {
                        break;
                    }
                    yield await encode(value);
                }
            } catch (error) {
                if (!signal.aborted) {
                    throw error;
                }
            }

            // refuse to end short at a lapse or a deadline
            const isLapsed = sync.SyncError.is(signal.reason, "CREDENTIAL_UNAUTHENTICATED");
            if (isLapsed || Deadline.isPassed(signal)) {
                throw signal.reason;
            }
        })();
    }

    /** Open the database with an object type's rows in a scope. */
    async #databaseOf(object: ObjectType, scope: string): Promise<DatabaseConnection> {
        // read ephemeral objects from memory
        if (object.storage === "ephemeral") {
            const ephemeral = this.requireEphemeral();
            await ephemeral.ready();

            return ephemeral.database;
        }
        // read external objects from the scope's files
        else if (object.storage === "external") {
            return ExternalStorage.of(this.external, [object.name]).open(scope);
        }
        // read durable objects from the database
        else {
            return this.database;
        }
    }

    /** Run a mutation's calls as a caller in one transaction, once per caller and identifier. */
    async mutate<const Calls extends readonly sync.Call[]>(
        caller: AccessContext,
        transaction: { readonly id: string; readonly calls: Calls },
        options: MutateOptions = {},
    ): Promise<ResultsOf<Calls>> {
        // parse each answer by its served type, or by the replicated one whose home answered it
        const answers = await this.#mutate(caller, transaction, options).catch(
            async (error: unknown) => {
                throw await this.#retryable(error);
            },
        );

        const isLocal =
            this.outbox === undefined &&
            transaction.calls.every((entry) =>
                this.objects.some((served) => served.isTypeOf(entry.type)),
            );

        return MethodCall.results(
            [...this.objects, ...this.replicated],
            transaction.calls,
            answers,
            isLocal,
        );
    }

    /** Run a mutation's calls as a caller in one transaction, answering untyped results. */
    async #mutate(
        caller: AccessContext,
        submitted: { readonly id: string; readonly calls: readonly sync.Call[] },
        options: MutateOptions,
    ): Promise<readonly unknown[]> {
        // place the calls without a scope in the mutation's scope
        const { scope: within } = options;
        const mutation =
            within === undefined
                ? submitted
                : {
                      ...submitted,
                      calls: submitted.calls.map((entry) => this.#place(entry, within)),
                  };

        // answer an empty mutation with no results
        const [first] = mutation.calls;
        if (first === undefined) {
            return [];
        }

        // refuse a caller whose credential reads alone, else join an open transaction
        if (caller.credential?.access === "read") {
            throw ObjectError.of(
                "WRITE_DENIED",
                `call to '${first.type.type}.${first.method}' is forbidden: the caller's credential reads alone`,
            );
        } else if (options.transaction !== undefined) {
            return this.#mutateInside(options.transaction, mutation, caller, options);
        }

        // write a change of the store's own local objects without a journal, as their device writes them for its tabs
        if (this.#journal === undefined && mutation.calls.every((call) => this.#isLocal(call))) {
            return this.database.transaction(
                async (transaction) =>
                    (await this.predict(transaction, mutation, caller, { position: 0 })).results,
            );
        }

        // send a change to its home, or queue one that needs no recent sign-in
        const home = await this.#remote(mutation, caller);
        if (home !== undefined) {
            const sent = sync.Mutation.parse(mutation);
            const isElevated = sent.calls.some((call) => this.isElevated(call));

            if (this.outbox === undefined || isElevated) {
                const { results, watermark } = await ObjectRemote.mutate(
                    home.remote,
                    home.home,
                    sent,
                    home.signer,
                    options.signal,
                );
                options.observed?.observe(watermark);

                return results;
            }
            const origin = Outbox.origin(caller.subject);
            await this.outbox.queue(sent, origin, undefined);

            return this.outbox.results(sent.id);
        }

        // resolve each call in one scope, of methods the caller's grant allows
        const site = options.site ?? CallSite.of(caller);
        const originals = mutation.calls.map((entry) => this.#resolve(entry, true, site));
        const scope = this.#mutationScope(originals);
        await this.#limit(originals, scope, caller);

        // write ephemeral objects apart
        const ephemeral = originals.filter((call) => call.object.storage === "ephemeral").length;
        if (ephemeral === originals.length) {
            return this.#mutateEphemeral(originals, scope, caller, mutation.id, options.writerId);
        } else if (ephemeral > 0) {
            throw ObjectError.of(
                "STORAGE_INVALID",
                "mutation is invalid: cannot write both durable and ephemeral objects",
            );
        }

        // expand calls into the calls they run after, and identify prepared creations
        const expanded = await this.#expand(originals, scope, caller, options.signal);
        const calls = await Promise.all(
            expanded.map((call) => ObjectStore.#identified(call, scope, this.environment)),
        );

        // identify the mutation and prepare external work
        const run = await this.#identify(mutation, originals, calls, scope, caller, options);
        const prepared = await this.#prepare(
            calls,
            scope,
            caller,
            run.request.requestId,
            run.request,
            options.signal,
        );
        const planned = { ...run, prepared };

        // execute through the journal, tracking the running call
        const progress: MutationProgress = { running: undefined };
        const results = await this.#executeDurable(planned, progress, options);

        // settle prepared work
        await this.#settle(ObjectStore.#settlementsOf(prepared));

        // answer the submitted calls without their expansions
        return zip(results, calls)
            .filter(([, call]) => call.as === undefined)
            .map(([result]) => result);
    }

    /** Predict a mutation of rows homed elsewhere, with its results, changes and next position. */
    async predict(
        database: DatabaseConnection,
        mutation: { readonly id: string; readonly calls: readonly sync.Call[] },
        caller: AccessContext,
        options: {
            /** The rows the calls target, read before the prediction. */
            readonly targets?: ReadonlyMap<string, Row>;
            /** The position of the mutation's next derived identifier, past its earlier calls. */
            readonly position: number;
            /** The steps of the requests the mutation undoes, by request. */
            readonly requests?: ReadonlyMap<string, readonly StoredStep[]>;
        },
    ): Promise<{
        readonly results: unknown[];
        readonly changes: readonly RowChange[];
        readonly position: number;
        readonly nested: readonly NestedCall[];
    }> {
        // run each predicted call in one uncommitted transaction over the replica, as the caller
        const transaction = Transaction.reading(database, options.position);
        const nested: NestedCall[] = [];
        const run = this.#predictor(transaction, mutation.id, options, nested);
        const results: unknown[] = [];
        try {
            for (const entry of mutation.calls) {
                results.push(await run(entry, caller, "write", CallSite.store));
            }

            // write the predicted changes into the database
            await transaction.changes.apply(database);
        } catch (error) {
            // leave the mutation to its home when the replica lacks a target
            // NOTE #Suspicious: Submission.predicted types the result, which an unpredicted call leaves undefined
            if (error instanceof AbsentTarget) {
                return {
                    results: mutation.calls.map(() => undefined),
                    changes: [],
                    position: options.position,
                    nested: [],
                };
            }

            // tell a duplicate by the object's names, as its home does
            const types = mutation.calls.map(({ type }) => this.requireType(type));

            throw types.reduce((failure, type) => type.conflict(failure), error);
        }

        return {
            results,
            changes: transaction.changes.changes,
            position: transaction.position,
            nested,
        };
    }

    /** Report whether a call changes a local object this store serves. */
    #isLocal(call: sync.Call): boolean {
        return ObjectType.find(this.objects, call)?.storage === "local";
    }

    /** Report whether a call's permission requires a recent sign-in. */
    isElevated(call: Pick<sync.Call, "type" | "method">): boolean {
        const object = this.typeOf(call);
        const permission = object?.methods[call.method]?.permission;

        return (
            object !== undefined &&
            permission !== undefined &&
            this.authorizer.schema.elevated.has(
                PermissionReference.key({ ...object.typeReference, name: permission }),
            )
        );
    }

    /** Report whether a page shows a call before its home answers, unknown ones included. */
    isPredicted(call: Pick<sync.Call, "type" | "method">): boolean {
        return this.typeOf(call)?.methods[call.method]?.isPredicted ?? true;
    }

    /** Refuse a call that needs a recent sign-in and waited in a queue. */
    static #queueError({ object, name }: Pick<MethodCall, "object" | "name">): Error {
        return ObjectError.of(
            "QUEUE_BLOCKED",
            `cannot '${name}' ${object.name}: the call waited in a queue`,
        );
    }

    /** Place a call without a scope in one, by its served or replicated type's route field. */
    #place(entry: sync.Call, scope: string): sync.Call {
        // keep a call with a scope or an unknown method
        const type = this.#catalog.typesByKey.get(ObjectTypeReference.key(entry.type));
        const field = type?.route.field;
        if (
            type === undefined ||
            !type.hasMethod(entry.method) ||
            (field !== undefined && Object.hasOwn(entry.input, field))
        ) {
            return entry;
        }

        // add the scope field
        return { ...entry, input: { ...type.scoped(entry.method, scope), ...entry.input } };
    }

    /** Run calls inside a running mutation without external work. */
    async #mutateInside(
        transaction: Transaction,
        mutation: { readonly id: string; readonly calls: readonly sync.Call[] },
        caller: AccessContext,
        options: MutateOptions,
    ): Promise<unknown[]> {
        // keep former keys and claim the written names before the transaction's commit, whoever opened it
        this.#enlist(transaction, options.observed);

        // run each call in order as the caller under the mutation's request, recorded under the component making it
        const recorded: CallOptions = {
            requestId: mutation.id,
            ...(options.component === undefined ? {} : { component: options.component }),
            ...(options.manager === undefined ? {} : { manager: options.manager }),
            ...(options.author === undefined ? {} : { author: options.author }),
            ...(options.times === undefined ? {} : { times: options.times }),
        };
        const results: unknown[] = [];
        for (const entry of mutation.calls) {
            results.push(
                await this.#runInside(
                    transaction,
                    entry,
                    caller,
                    true,
                    CallSite.store,
                    undefined,
                    recorded,
                ),
            );
        }

        return results;
    }

    /** Run one platform call inside a running mutation, a client's only on client methods. */
    async #runInside(
        transaction: Transaction,
        entry: sync.Call,
        caller: AccessContext,
        mutates: boolean,
        site: CallSite,
        parent: MethodCall | undefined,
        options: CallOptions,
    ): Promise<unknown> {
        // place the call in the calling method's scope unless it has another
        const placed = parent === undefined ? entry : this.#place(entry, parent.scope);

        // resolve the call, refusing external work and other storages, except events beside durable rows
        const { object, name, input } = ObjectType.resolve(
            this.#callable(placed, mutates, this.#replicaTypes),
            placed,
            mutates,
            site,
        );
        const storage = parent?.object.storage ?? "durable";
        const isBeside = object.storage === "events" && storage === "durable";

        // read external objects outside the transaction, consistent as their rows never change
        if (object.storage === "external" && !mutates && parent !== undefined) {
            return this.query(caller, placed);
        }

        // refuse other storages and external work
        if (this.served(object).method(name).prepare !== undefined) {
            throw new TypeError(
                `'${object.name}.${name}' does external work, so it cannot run inside a transaction`,
            );
        } else if (object.storage !== storage && !isBeside) {
            throw new TypeError(`${object.name} is stored outside the transaction's storage`);
        }

        // authorize the caller in the call's scope, at the calling method's time
        const scope = this.#readScope(object, name, input);
        const authorization = await this.authorizeHere(transaction, scope, caller, {
            ...(parent === undefined ? {} : { now: parent.now, isNested: true }),
            calls: [{ object, name }],
        });

        // write for the call's declaration, if any
        const writing =
            options.manager === undefined ? authorization : authorization.applying(options.manager);

        return this.#execute(transaction, writing, object, name, input, caller, options);
    }

    /** Read the one scope a mutation's calls act in. */
    #mutationScope(originals: readonly ReturnType<typeof ObjectType.resolve>[]): string {
        // require every call to act in the first call's scope
        const first = nth(originals, 0);
        const scope = this.#readScope(first.object, first.name, first.input);
        if (
            originals.some((call) => this.#readScope(call.object, call.name, call.input) !== scope)
        ) {
            throw ObjectError.of(
                "SCOPES_INVALID",
                "mutation is invalid: its calls must act in one scope",
            );
        }

        return scope;
    }

    /** Identify a durable mutation by caller, scope and request id, with its redacted calls. */
    async #identify(
        mutation: { readonly id: string; readonly calls: readonly sync.Call[] },
        originals: readonly ReturnType<typeof ObjectType.resolve>[],
        calls: readonly Expansion[],
        scope: string,
        caller: AccessContext,
        options: MutateOptions,
    ): Promise<MutationRun> {
        // require an authenticated caller the journal keys the mutation by
        if (caller.subject === undefined) {
            throw ObjectError.of(
                "CALLER_UNAUTHENTICATED",
                "authentication required: a mutation needs an authenticated caller",
            );
        }

        return {
            id: mutation.id,
            scope,
            caller,
            ...(options.component === undefined ? {} : { component: options.component }),
            ...(options.manager === undefined ? {} : { manager: options.manager }),
            ...(options.author === undefined ? {} : { author: options.author }),
            ...(options.times === undefined ? {} : { times: options.times }),
            ...(options.observed === undefined ? {} : { observed: options.observed }),
            isQueued: options.isQueued === true,
            after: options.after ?? [],
            calls,
            prepared: [],
            request: { caller: Caller.key(caller), scope, requestId: mutation.id },
            fingerprint: await this.#fingerprint(mutation, originals),
            redacted: calls.map((call) =>
                call.object.redaction(call.name).redactFields(call.input),
            ),
        };
    }

    /** Execute a planned mutation once: commit it, else answer the outcome its journal recorded. */
    async #executeDurable(
        planned: MutationRun,
        progress: MutationProgress,
        { signal, written, failed }: Pick<MutateOptions, "signal" | "written" | "failed">,
    ): Promise<unknown[]> {
        // reject a key expired or in the future
        RequestId.expiry(planned.request.requestId, this.clock.now());
        try {
            // run the authorized calls over a transaction committed with their records, again while it loses a race
            const commit = () =>
                this.database.commit(async (transaction) => {
                    // run the calls as their authorized caller
                    const results = await this.#run(transaction, planned, progress);

                    // skip the read check of a run that changes no rows
                    const isUnchanged = transaction.changes.writes("every") === 0;
                    if (isUnchanged && planned.prepared.every((work) => work === undefined)) {
                        transaction.ignoreReads();
                    }

                    // attribute a run that wrote changes
                    if (transaction.changes.writes("every") > 0) {
                        const attribution = Attribution.of(planned.caller);
                        transaction.record(async (connection) => {
                            connection.log.attribute(attribution, planned.after);
                        }, "attribution");
                    }

                    // record scopes written to logged tables so watermark() can reuse the watched head
                    const writtenScopes = new Set<string>();
                    for (const change of transaction.changes.changes) {
                        if (this.#feedTables.has(change.table)) {
                            const row = change.after ?? change.before;
                            if (typeof row?.["scope"] === "string") {
                                writtenScopes.add(row["scope"]);
                            }
                        }
                    }

                    // name the tables written
                    const tables = new Set(
                        transaction.changes.changes.map(({ table }) => table[TABLE].sqlName),
                    );

                    return { results, writtenScopes, tables: [...tables] };
                });

            // commit and record the watched position for scopes written to logged tables
            const runCommit = async () => {
                // hand on the tables written once they are committed
                const { results, writtenScopes, tables } = await commit();
                written?.(tables);

                // record the position of the written scopes
                if (writtenScopes.size > 0) {
                    const position = await this.database.log.peek();
                    if (position !== undefined) {
                        this.#lastCommit = { position, scopes: writtenScopes };
                    }
                }

                return results;
            };

            // wait outside the transaction for stale access replicas, then commit again
            try {
                return await runCommit();
            } catch (error) {
                if (!ObjectStore.#isStale(error)) {
                    throw error;
                }
                await this.waitAccess(planned.scope, planned.caller.subject, signal);

                return await runCommit();
            }
        } catch (error) {
            // answer the outcome an earlier or concurrent run recorded
            const committed = await this.journal.replay(planned.request, planned.fingerprint);
            if (committed !== undefined) {
                return committed;
            }

            // roll back prepared work
            await this.#settle(ObjectStore.#settlementsOf(planned.prepared));

            // map a commit conflict to the object's conflict error
            let failure: unknown = error;
            let failedIndex = progress.running;
            for (const [index, call] of planned.calls.entries()) {
                const mapped = call.object.conflict(error);
                if (mapped !== error) {
                    failure = mapped;
                    failedIndex ??= index;
                    break;
                }
            }

            // record the failed call for audit and retries
            if (failedIndex !== undefined) {
                await this.#recordFailure(planned, failedIndex, failure);

                // count the submitted calls before it, as an expansion runs before its own call
                const before = planned.calls.slice(0, failedIndex);
                failed?.(before.filter((call) => call.as === undefined).length);
            }
            throw failure;
        }
    }

    /** Allow a mutation's caller in its chain, refusing installation writes to capped spaces. */
    async #authorizeRun(transaction: Transaction, planned: MutationRun): Promise<Authorization> {
        // allow the caller in the scope chain the mutation reads
        const authorization = await this.authorizeHere(transaction, planned.scope, planned.caller, {
            request: planned.id,
            calls: planned.calls,
        });

        // refuse an installation's writes to a space whose storage is capped, the submitted calls deciding
        if (principal.installation.is(this.principal)) {
            authorization.requireUncapped(planned.calls.filter((call) => call.as === undefined));
        }

        // write for the run's declaration, if any
        return planned.manager === undefined
            ? authorization
            : authorization.applying(planned.manager);
    }

    /** Digest a mutation's calls with their sensitive inputs redacted. */
    async #fingerprint(
        mutation: { readonly id: string; readonly calls: readonly sync.Call[] },
        originals: readonly ReturnType<typeof ObjectType.resolve>[],
    ): Promise<string> {
        const sensitive: unknown[] = [];
        const calls = zip(mutation.calls, originals).map(([entry, { object, name, input }]) => ({
            type: entry.type,
            method: entry.method,
            input: object.redaction(name).redactFields(input, (found) => sensitive.push(found)),
        }));

        return this.journal.fingerprint({ id: mutation.id, calls }, sensitive);
    }

    /** Execute a mutation's calls in order, recording each for retries after commit. */
    async #run(
        transaction: Transaction,
        run: MutationRun,
        progress: MutationProgress,
    ): Promise<unknown[]> {
        // execute the calls in order
        const decidingTables = this.authorizer.schema.decidingTables;
        let sharedAuthorization:
            | { readonly authorization: Authorization; readonly writes: number }
            | undefined;
        const executed: unknown[] = [];
        for (const [index, call] of run.calls.entries()) {
            // read who the call acts as
            progress.running = index;
            const now = run.caller.now;
            const caller =
                call.as === undefined
                    ? run.caller
                    : AccessContext.of(await Grant.chain(transaction.view(), call.as, now), now);

            // authorize the call, reusing the batch caller's authorization while deciding tables stay unchanged
            let current: Authorization;
            if (call.as === undefined) {
                const writes = transaction.changes.writes(decidingTables);
                if (sharedAuthorization === undefined || sharedAuthorization.writes !== writes) {
                    const resolved = await this.authorize(transaction, run.scope, caller, {
                        request: run.id,
                        mode: "write",
                    });
                    sharedAuthorization = {
                        authorization:
                            run.manager === undefined ? resolved : resolved.applying(run.manager),
                        writes,
                    };
                }
                current = sharedAuthorization.authorization;
                this.#requireHere(current, [call]);
                if (principal.installation.is(this.principal)) {
                    current.requireUncapped([call]);
                }
            }
            // authorize a delegated call directly
            else {
                current = await this.#authorizeRun(transaction, {
                    ...run,
                    caller,
                    calls: [call],
                });
            }
            const options: CallOptions = {
                prepared: run.prepared[index],
                ...(call.as === undefined ? {} : { as: call.as }),
                ...(call.expansion === undefined ? {} : { expansion: call.expansion }),
                ...(run.component === undefined ? {} : { component: run.component }),
                ...(run.author === undefined ? {} : { author: run.author }),
                ...(run.times === undefined ? {} : { times: run.times }),
                isQueued: run.isQueued,
                requestId: run.request.requestId,
                request: ObjectStore.#callRequest(run, index),
            };
            executed.push(
                await this.#execute(
                    transaction,
                    current,
                    call.object,
                    call.name,
                    call.input,
                    run.caller,
                    options,
                ),
            );
        }

        // keep former keys, rewrite identifiers and claim the written names before the commit, and commit prepared settlements when any exist
        progress.running = undefined;
        this.#enlist(transaction, run.observed);
        if (run.prepared.some((work) => work?.settlement !== undefined)) {
            transaction.record((committing) => this.#commit(committing, run.prepared));
        }

        return executed;
    }

    /** Read the key the store signs files with, refusing a store serving no methods. */
    fileKey(): Promise<HmacKey> {
        // read it once, and again after a failed read
        this.#fileKey ??= (async () => {
            const read = present(this.#callKey, "the key of a store whose rows have files");

            return new HmacKey(await read(this.environment.crypto), this.environment.crypto);
        })().catch((error: unknown) => {
            this.#fileKey = undefined;
            throw error;
        });

        return this.#fileKey;
    }

    /** Enlist the written objects' keys, identifiers, names and files in a transaction's commit. */
    #enlist(transaction: Transaction, observed: Bookmark | undefined): void {
        // enlist only the participants of the served types, keeping former keys after identifiers change
        if (this.objects.some((type) => type.numbering?.identifier === "live")) {
            Numbered.enlist(transaction, this);
        }
        if (this.objects.some((type) => FormerKey.isKept(type))) {
            FormerKey.enlist(transaction, this);
        }
        if (this.objects.some((type) => type.declared.mergeable !== undefined)) {
            Merge.enlist(transaction, this);
        }
        if (this.directory !== undefined) {
            Reservation.enlist(transaction, this, observed ?? new Bookmark());
        }

        // leave the files of a replica's predictions to their home
        if (
            this.outbox === undefined &&
            this.objects.some((type) => Object.values(type.fields).some((field) => field.hasFile))
        ) {
            ObjectFile.enlist(transaction, this);
        }
    }

    /** Record a mutation's failed call for audit and retries, leaving denials to procedures. */
    async #recordFailure(run: MutationRun, position: number, error: unknown): Promise<void> {
        // skip a denial
        const outcome = AuditRecorder.outcome(error);
        if (outcome.kind === "denied") {
            return;
        }

        // record the failed call with its request
        const failed = nth(run.calls, position);
        const { action, values } = failed.object.auditCall(failed.name, failed.input, run.scope);
        await this.audit(run.scope, run.caller, {
            package: failed.object.package,
            ...(run.component === undefined ? {} : { component: run.component }),
        }).record(
            undefined,
            action,
            { ...values, outcome },
            "activity",
            ObjectStore.#callRequest(run, position),
        );
    }

    /** Build the request record of a mutation's call at a position. */
    static #callRequest(run: MutationRun, position: number): CallRequest {
        return {
            requestId: run.request.requestId,
            caller: run.request.caller,
            position,
            digest: run.fingerprint,
            input: nth(run.redacted, position),
        };
    }

    /** Expand calls whose methods list the calls they run after, each run as its author. */
    async #expand(
        calls: readonly ReturnType<typeof ObjectType.resolve>[],
        scope: string,
        caller: AccessContext,
        signal: AbortSignal | undefined,
    ): Promise<Expansion[]> {
        // pass calls whose methods expand into nothing
        const methods = calls.map((call) => this.served(call.object).method(call.name));
        if (methods.every((method) => method.expand === undefined)) {
            return [...calls];
        }

        // list each expanding call's calls before it, as the caller reads them now over a mutation that never commits
        const reading = Transaction.reading(this.database);
        const authorization = await this.authorizeHere(reading, scope, caller, {
            calls,
            ...(signal === undefined ? {} : { signal }),
        });
        const expanded: Expansion[] = [];
        for (const [call, method] of zip(calls, methods)) {
            // pass a call that expands into nothing
            if (method.expand === undefined) {
                expanded.push(call);
            }
            // run each listed call as its author first, hiding a denial the caller cannot see
            else {
                const built = await this.#context(
                    reading,
                    authorization,
                    call.object,
                    call.name,
                    call.input,
                    caller,
                ).catch(async (error: unknown) => {
                    throw await this.#conceal(authorization, caller, undefined, error);
                });
                let listed: readonly BranchEntry[];
                try {
                    listed = await method.expand(built.context);
                } catch (error) {
                    throw await this.#conceal(authorization, caller, built.context.target, error);
                }
                for (const { author, actors, ...entry } of listed) {
                    expanded.push({
                        ...this.#resolve(this.#place(entry, scope), true, CallSite.of(caller)),
                        as: { subject: author, actors },
                    });
                }
                expanded.push({ ...call, expansion: listed });
            }
        }

        return expanded;
    }

    /** Apply a scope's published pages to a target this store serves, answering its position. */
    async #applyAs(
        subscription: sync.Subscription,
        pages: readonly sync.Page[],
        caller: AccessContext,
    ): Promise<ApplyResult> {
        // refuse a publication other than durable
        if (subscription.publication !== DURABLE_PUBLICATION) {
            throw ObjectError.of(
                "PUBLICATION_INVALID",
                `publication '${subscription.publication}' is invalid: only queries publish`,
            );
        }

        // refuse a target this store does not serve, or one outside the published scope's chain
        const { scope, target } = subscription;
        const chain = await Scope.chain(this.database.snapshot(), scope);
        const reached =
            target === Scope.universe.id
                ? chain.length
                : chain.findIndex((link) => link.object.id === target);
        if (!this.isOwn(target) || reached === -1) {
            throw ObjectError.of(
                "SCOPE_OUTSIDE_CHAIN_INVALID",
                `scope '${target}' is invalid: outside the scope chain of '${scope}'`,
            );
        }

        // refuse a publisher other than a scope of the chain below the target
        const below = chain.slice(0, reached);
        if (!below.some((link) => link.object.id === caller.subject.id)) {
            throw ObjectError.of(
                "PUBLISHER_OUTSIDE_SCOPE_DENIED",
                `publisher '${caller.subject.id}' is forbidden: a scope outside the chain of '${scope}' below '${target}' cannot publish its rows`,
            );
        }

        // refuse rows of another scope, owner or name, or referencing objects absent here
        await Published.verify(below, pages, [...this.objects, ...this.#catalog.follows], this);

        // refuse pages of a query the types here refuse
        const { queries } = DurableParameters.parse(subscription.parameters);
        this.followed.queries(queries, [scope]).require();

        // apply the pages, and answer the position reached
        const replica = this.source.buildReplica(subscription);
        const { audience } = this.source.publication(subscription);
        const pushed = { subscription, audience, direction: "push" } as const;
        await replica.register(this.database, pushed);
        const isHome = (table: Table, row: Row) => this.isHome(table, row);
        await Array.fromAsync(replica.apply(this.database, pages, { ...pushed, isHome }));
        const { after, previous } = await replica.resume(this.database, subscription);

        // answer no position for other queries than the reflected ones, so the publisher sends every row
        const isReflected = after !== undefined && previous === undefined;

        return isReflected ? { position: after } : {};
    }

    /** Run a client's pushed mutations in order as its caller, returning the scope's watermark. */
    async #pushAs(
        scope: string,
        mutations: readonly sync.Mutation[],
        caller: AccessContext,
        pusher: {
            readonly writerId?: string;
            readonly origin?: string;
            readonly isQueued: boolean;
        },
    ): Promise<PushResult> {
        // run each mutation in a separate transaction, or queue it, answering this store's watermark
        const { writerId, origin, isQueued } = pusher;
        const outcomes: PushResult["outcomes"][number][] = [];
        const queued: string[] = [];
        let lastWatermark: Watermark | undefined;
        for (const pushed of mutations) {
            const mutation = {
                ...pushed,
                calls: pushed.calls.map((call) => this.#place(call, scope)),
            };
            try {
                // answer one that ran before a release changed its methods
                const ran = mutation.calls.every((call) => this.#isCurrent(call))
                    ? undefined
                    : await this.#journal?.replay({
                          caller: Caller.key(caller),
                          scope,
                          requestId: mutation.id,
                      });
                if (ran !== undefined) {
                    const watermark = await this.watermark(scope);
                    outcomes.push({
                        id: mutation.id,
                        outcome: { value: JsonValue.of(ran), watermark },
                    });
                    continue;
                }

                // require the mutation to act in the pushed scope
                const leading = nth(mutation.calls, 0);
                const site = CallSite.of(caller);
                const first = this.#isUplinked(leading)
                    ? ObjectType.resolve(this.replicated, leading, true, site)
                    : this.#resolve(leading, true, site);
                if (this.#readScope(first.object, first.name, first.input) !== scope) {
                    throw ObjectError.of(
                        "SCOPE_INVALID",
                        `mutation pushed to '${scope}' is invalid: acts in another scope`,
                    );
                }
                // refuse elevated calls from a queue
                if (isQueued && mutation.calls.some((call) => this.isElevated(call))) {
                    throw ObjectStore.#queueError(first);
                }

                // queue a mutation of rows homed elsewhere, else run it here
                const home =
                    this.outbox === undefined ? undefined : await this.#remote(mutation, caller);
                if (this.outbox !== undefined && home !== undefined && isQueued) {
                    await this.outbox.queue(
                        mutation,
                        origin ?? Outbox.origin(caller.subject),
                        undefined,
                    );
                    queued.push(mutation.id);
                } else {
                    let tables: readonly string[] | undefined;
                    const results = await this.mutate(caller, mutation, {
                        ...(writerId === undefined ? {} : { writerId }),
                        isQueued,
                        written: (names) => {
                            tables = names;
                        },
                    });
                    const watermark = await this.watermark(scope);
                    lastWatermark = watermark;
                    outcomes.push({
                        id: mutation.id,
                        outcome: {
                            value: JsonValue.of(results),
                            watermark,
                            ...(tables === undefined ? {} : { tables: [...tables] }),
                        },
                    });
                }
            } catch (error) {
                // record final failures, rethrow transient ones and those of a release not served here
                const failure = Replay.failure(error);
                if (failure === undefined || !this.#decides(mutation, failure.error)) {
                    throw error;
                }

                // capture and hide a broken method, and answer any other refusal as it is
                const isBroken = failure.error.code === "INTERNAL_SERVER_ERROR";
                const answered = isBroken
                    ? Failure.of(CallError.report(error, this.environment.telemetry))
                    : failure.error;
                outcomes.push({ id: mutation.id, outcome: { error: answered } });

                // log the refusal
                this.instruments.log.warn("destack.object.mutation.refused", {
                    "destack.object.mutation.id": mutation.id,
                    "destack.object.mutation.type": nth(mutation.calls, 0).type.type,
                    "destack.object.mutation.method": nth(mutation.calls, 0).method,
                    "destack.caller.subject": Subject.key(caller.subject),
                    "destack.caller.actors": caller.actors
                        .map((actor) => Subject.key(actor))
                        .join(" "),
                    "destack.caller.contacts": caller.contacts.length,
                    "error.type": failure.error.reason,
                    "error.message": failure.error.message,
                });
            }
        }

        // reuse the last executed mutation's watermark when nothing was queued
        const watermark =
            queued.length === 0 && lastWatermark !== undefined
                ? lastWatermark
                : await this.watermark(scope);

        return { outcomes, queued, watermark };
    }

    /** Find the served replica of an object type with the store's handlers. */
    served<Type extends ObjectType>(object: Type): Type {
        const found = this.#queryable.find((served): served is Type => served.isCopyOf(object));
        if (found === undefined) {
            throw new TypeError(`object store does not serve ${object.name}`);
        }

        return found;
    }

    /** Decide whether the store keeps a type's rows only as replicas, serving it nowhere here. */
    replicates(object: ObjectType): boolean {
        return (
            this.database.replicates(object.table) &&
            !this.#catalog.installed.has(ObjectTypeReference.key(object.typeReference))
        );
    }

    /** Report whether the store writes a served scope's rows of a type, as it installs the type. */
    writes(type: ObjectTypeReference, scope: string): boolean {
        return (
            this.partitions.slice(1).includes(scope) &&
            this.#catalog.installed.has(ObjectTypeReference.key(type))
        );
    }

    /** Decide whether a scope's rows of a type are replicas here, written only by their home. */
    async isReplica(object: ObjectType, snapshot: Snapshot, scope: string): Promise<boolean> {
        // write the propagated rows of a scope the store serves, such as a home's account's, of a type it installs
        const isOriginated =
            object.propagated !== undefined && this.writes(object.typeReference, scope);
        if (isOriginated || object.storage !== "durable") {
            return false;
        }

        // replicate the propagated rows of a scope enclosing the store's, whether their replica arrived yet
        const isEnclosing =
            object.propagated !== undefined && (await this.#isAbove(snapshot, scope));

        return (
            isEnclosing ||
            this.replicates(object) ||
            (await sync.ReplicaSet.isReplicated(snapshot, scope, object.table))
        );
    }

    /** Report whether every call of a mutation writes rows homed elsewhere. */
    async #isForwarded(transaction: { readonly calls: readonly sync.Call[] }): Promise<boolean> {
        // forward nothing without a route to other homes
        if (this.subscriber === undefined) {
            return false;
        }

        // forward a call another store answers, or in a scope only another home holds
        const view = this.database.snapshot();
        const isElsewhere = async (call: sync.Call) => {
            const scope = this.#readCallScope(call);
            const [held] = scope === undefined ? [] : await Scope.read(view, [scope]);

            return (
                scope !== undefined && held === undefined && (await this.#home(scope)) !== undefined
            );
        };
        for (const call of transaction.calls) {
            const isAnswered = !this.#isUplinked(call) && !this.#isUnhandled(call);
            if (isAnswered && !(await isElsewhere(call))) {
                return false;
            }
        }

        return true;
    }

    /** Find a forwarded mutation's home and signer, refusing calls the caller may not forward. */
    async #remote(
        mutation: { readonly calls: readonly sync.Call[] },
        caller: AccessContext,
    ): Promise<
        | { readonly home: string; readonly remote: ObjectRemote; readonly signer: Signer }
        | undefined
    > {
        // leave a mutation of rows stored here
        const home = (await this.#isForwarded(mutation)) ? await this.#homeOf(mutation) : undefined;
        if (home === undefined) {
            return undefined;
        }

        // sign as the caller, and check each call
        const signer = Signer.of(caller);
        for (const call of mutation.calls) {
            await this.#requireForwardable(caller, call);
        }

        return { ...home, signer };
    }

    /** Refuse a forwarded call outside the caller's grants, before it leaves the store. */
    async #requireForwardable(caller: AccessContext, call: sync.Call): Promise<void> {
        // check a delegate's calls on rows the store holds
        const object = present(this.typeOf(call), `the type of ${call.method}`);
        const scope = this.#readScope(object, call.method, call.input);
        const isHeld = await this.isReplica(object, this.database.snapshot(), scope);
        if (caller.grants.length === 0 || !isHeld) {
            return;
        }
        const authorization = await this.authorize(
            Transaction.reading(this.database),
            scope,
            caller,
        );

        // read the stored and written rows
        const id = typeof call.input["id"] === "string" ? call.input["id"] : undefined;
        const stored =
            id === undefined
                ? undefined
                : await this.database.snapshot().read(object.table).findFirst({ where: { id } });
        const table = object.table[TABLE];
        const written = Row.parse(table.row({ ...stored, scope, ...call.input }));

        // require the grant to allow both rows
        await authorization.requireGranted({
            object,
            name: call.method,
            ...(id === undefined ? {} : { id }),
            rows: stored === undefined ? [written] : [Row.parse(table.row(stored)), written],
        });
    }

    /** Report whether a query of a replicated type runs at its rows' home. */
    #isHomeQuery(object: ObjectType, method: Method): boolean {
        // run a handled query here only when every row is here: propagated or published to this store
        const isWhole = object.propagated !== undefined || Published.is(object);

        return (
            (method.handler === undefined || !isWhole) &&
            !method.mutates &&
            this.#queryable.some((replica) => replica.same(object)) &&
            !this.objects.some((served) => served.same(object))
        );
    }

    /** Answer a custom query at its rows' home, as the caller's subject. */
    async #queryHome(
        object: ObjectType,
        name: string,
        input: JsonObject,
        scope: string,
        caller: AccessContext,
    ): Promise<unknown> {
        // find the home of the call's rows, refusing a call nothing here answers
        const call = {
            type: object.typeReference,
            method: name,
            input,
            ...object.version(name),
        };
        const home = (await this.remoteOf(call))?.remote;
        if (home === undefined) {
            throw ObjectError.of(
                "HOME_HANDLER_REQUIRED",
                `handler of '${object.name}.${name}' at the rows' home is required`,
            );
        }

        return home.call(scope, call, Signer.of(caller));
    }

    /** Report whether a call's type's rows replicate from their home instead of living here. */
    #isUplinked(call: sync.Call): boolean {
        const object = this.typeOf(call);

        return object !== undefined && !this.objects.some((served) => served.same(object));
    }

    /** Report whether no handler here runs a call that changes replicated rows of a served type. */
    #isUnhandled(call: sync.Call): boolean {
        // find the type as this store serves it
        const type = this.typeOf(call);
        const object = this.objects.find((served) => type !== undefined && served.same(type));
        const method = object?.methods[call.method];

        return (
            object !== undefined &&
            method?.kind === "custom" &&
            method.mutates &&
            method.handler === undefined &&
            this.database.replicates(object.table)
        );
    }

    /** Report whether the store has a call's method in the edition of the call. */
    #isCurrent(call: sync.Call): boolean {
        const object = this.typeOf(call);

        return (
            object?.hasMethod(call.method) === true &&
            object.inputEdition(call.method) === call.edition
        );
    }

    /** Report whether a refusal decides on a mutation: the store serves its calls' releases. */
    #decides(mutation: sync.Mutation, failure: Failure): boolean {
        return mutation.calls.every((call) => {
            // leave a type the store lacks to the store that has it
            const object = this.typeOf(call);
            if (object === undefined) {
                return false;
            }

            // leave what an earlier release does not understand or breaks on to the later one
            const isLater = Version.compare(call.release, object.package.version) > 0;
            const isEarlier =
                failure.code === "BAD_REQUEST" || failure.code === "INTERNAL_SERVER_ERROR";

            return !(isLater && isEarlier);
        });
    }

    /** Cached replica routing results keyed by replica_request and replica commit versions. */
    #replicaRoutes:
        | {
              readonly requestVersion: number;
              readonly replicaVersion: number;
              readonly routes: Map<
                  string,
                  { readonly remote: ObjectRemote; readonly chain: readonly string[] } | undefined
              >;
          }
        | undefined;

    /** Find the remote and chain of the followed replica of a call's table. */
    async #replicaOf(
        call: sync.Call,
    ): Promise<{ readonly remote: ObjectRemote; readonly chain: readonly string[] } | undefined> {
        // list the followed replicas of the call's table
        const object = this.typeOf(call);
        if (object === undefined) {
            return undefined;
        }
        const scope = this.#readScope(object, call.method, call.input);
        const [requestVersion, replicaVersion] =
            this.database.cacheVersions([
                replicaRequest[TABLE].sqlName,
                sync.replica[TABLE].sqlName,
            ]) ?? [];
        const key = `${object.table[TABLE].sqlName}\0${scope}`;
        const cached = this.#replicaRoutes;
        if (
            requestVersion !== undefined &&
            replicaVersion !== undefined &&
            cached?.requestVersion === requestVersion &&
            cached.replicaVersion === replicaVersion &&
            cached.routes.has(key)
        ) {
            return cached.routes.get(key);
        }
        const followed = (await this.sink.followed()).flatMap(
            ({ subscription, publisher, replica: active }) => {
                const replica = this.source.replicaOf(subscription, object, active);

                return replica !== undefined && ObjectRemote.is(publisher)
                    ? [{ replica, remote: publisher }]
                    : [];
            },
        );

        // prefer the replica of the call's scope, else one that relays it
        const own = followed.find((entry) => entry.replica.scope === scope);
        const ordered = own === undefined ? followed : [own];
        let route: { readonly remote: ObjectRemote; readonly chain: readonly string[] } | undefined;
        for (const entry of ordered) {
            const chain = await entry.replica.chain(this.database);
            if (entry === own || chain.includes(scope)) {
                route = { remote: entry.remote, chain };
                break;
            }
        }
        if (requestVersion !== undefined && replicaVersion !== undefined) {
            let routes = this.#replicaRoutes;
            if (
                routes?.requestVersion !== requestVersion ||
                routes.replicaVersion !== replicaVersion
            ) {
                routes = {
                    requestVersion,
                    replicaVersion,
                    routes: new Map(),
                };
                this.#replicaRoutes = routes;
            }
            routes.routes.set(key, route);
        }

        return route;
    }

    /** Find the remote taking a call, with the chain of the replica relaying it. */
    async remoteOf(
        call: sync.Call,
    ): Promise<{ readonly remote: ObjectRemote; readonly chain: readonly string[] } | undefined> {
        // take the replica's remote and chain
        const followed = await this.#replicaOf(call);
        if (followed !== undefined) {
            return followed;
        }

        // call a scope outside the chain at its home's remote, else the store's remote
        const scope = this.#readCallScope(call);
        const homed = scope === undefined ? undefined : await this.#home(scope);
        const remote = homed ?? this.subscriber?.remote;

        return remote === undefined ? undefined : { remote, chain: [] };
    }

    /** Find the remote of a scope's home outside the store's chain, absent for one within it. */
    async #home(scope: string): Promise<ObjectRemote | undefined> {
        // leave the store's own scope and stores without a publisher to the local remote
        if (scope === this.scope || this.subscriber?.publisher === undefined) {
            return undefined;
        }

        // leave the scopes the store holds to its own remote
        const view = this.database.snapshot();
        const [row] = await Scope.read(view, [scope]);
        const isWithin = row !== undefined && Scope.within(row, this.scope);
        const isInside = isWithin || (await this.#isAbove(view, scope));
        const publisher = isInside ? undefined : this.subscriber.publisher(scope);

        return publisher !== undefined && ObjectRemote.is(publisher) ? publisher : undefined;
    }

    /** Decide whether a scope is above the store's scope. */
    async #isAbove(view: Snapshot, scope: string): Promise<boolean> {
        // skip the store's own scope and stores without a chain
        if (scope === this.scope || (await this.chain(view)) === undefined) {
            return false;
        }

        // find the scope in the store's chain
        const chain = await Scope.chain(view, this.scope);

        return chain.some((link) => link.object.id === scope);
    }

    /** Find a mutation's one home and the remote reaching it, absent for rows stored here. */
    async #homeOf(mutation: {
        readonly calls: readonly sync.Call[];
    }): Promise<{ readonly home: string; readonly remote: ObjectRemote } | undefined> {
        // read each distinct (type, scope) pair once, leaving a mutation of rows the database stores itself
        const view = this.database.snapshot();
        const checked = new Map<string, Promise<string | undefined>>();
        const routed = await Promise.all(
            mutation.calls.map((call) => {
                // skip calls without a resolved type or scope
                const object = this.typeOf(call);
                const scope = this.#readCallScope(call);
                if (object === undefined || scope === undefined) {
                    return Promise.resolve(undefined);
                }

                // send a call no handler here runs to its rows' home
                if (this.#isUnhandled(call)) {
                    return Promise.resolve(scope);
                }

                // check each distinct (type, scope) pair once per mutation
                const key = `${object.table[TABLE].sqlName}\0${scope}`;
                let result = checked.get(key);
                if (result === undefined) {
                    result = (async () => {
                        // check whether the table replicates here or lives outside the chain
                        const isReplica = await this.isReplica(object, view, scope);
                        if (isReplica) {
                            return scope;
                        }
                        const isOutside = (await this.#home(scope)) !== undefined;

                        return isOutside ? scope : undefined;
                    })();
                    checked.set(key, result);
                }

                return result;
            }),
        );
        const homes = new Set(routed);
        if (homes.size === 1 && homes.has(undefined)) {
            return undefined;
        }

        // refuse a mutation mixing rows stored here, or rows of several homes
        const [home, other] = homes;
        if (homes.has(undefined)) {
            throw ObjectError.of(
                "HOMES_INVALID",
                "mutation is invalid: must change rows of one home, local or replicated",
            );
        } else if (home === undefined || other !== undefined) {
            throw ObjectError.of(
                "HOMES_INVALID",
                `mutation is invalid: a mutation must change rows of one home, but its calls change rows of '${String(home)}' and '${String(other)}'`,
            );
        }

        // reach the home through the remote of its replica
        const remote = (await this.remoteOf(nth(mutation.calls, 0)))?.remote;
        if (remote === undefined) {
            throw ObjectError.of(
                "REPLICA_RECEIVER_REQUIRED",
                "receiver of replicated row changes is required",
            );
        }

        return { home, remote };
    }

    /** List the store's job sets: the replicas' sync, then the store's and each package's. */
    control(): readonly ObjectControllerSet[] {
        // sync the replicas at once
        const { subscriber } = this;
        const syncing = this.syncing();
        const synced = (signal: AbortSignal) =>
            subscriber === undefined ? Promise.resolve() : this.#waitReady(signal);

        // run the store's own jobs once synced
        const { served } = this.#catalog;
        const servedIds = new Set(served.map((entry) => entry.package.id));
        const tables = [
            ...this.#catalog.tables,
            ...served.flatMap((entry) => entry.package.tables),
        ];
        const expiring = [...new Set(tables)].filter((table) => table[TABLE].expiry !== undefined);
        const store: ControllerSet = {
            controllers: [
                ...this.#storeControllers(),
                ...expiring.map((table) => ControlLoop.expiry(table, this.database)),
            ],
            projections: [],
            cursors: this.#journal === undefined ? [] : this.#journal.events.cursors(),
            activation: synced,
        };

        // run each unserved package's types' jobs once synced, as one set a package
        const unserved = new Map(
            [...this.objects, ...this.#catalog.provisioned]
                .filter((object) => !servedIds.has(object.package.id))
                .map((object) => [object.package.id, object.package]),
        );
        const own = [...unserved.values()].flatMap((each) =>
            ObjectStore.#setsOf(
                this.#objectControl(each.id),
                { release: `${each.id}@${each.version}`, changes: each.id },
                synced,
            ),
        );

        // run each package's jobs once synced and its installation activated
        const packages = served.flatMap((entry) => {
            // read the package's types' jobs
            const { id, version } = entry.package;
            const activation = entry.server?.activation;

            return ObjectStore.#setsOf(
                this.#objectControl(id),
                { release: `${id}@${version}`, changes: id },
                async (signal) => {
                    await synced(signal);
                    await activation?.(signal);
                },
            );
        });

        // push each target's published types in one stream, again once a package's version changes
        const streams = Published.streams(this.objects);
        const versions = [...new Set(streams.flat().map((object) => object.package))]
            .map((each) => `${each.id}@${each.version}`)
            .toSorted();
        const publishing: ControllerSet = {
            controllers: [],
            projections: streams.map((types) => Published.projection(this, types)),
            cursors: [],
            activation: synced,
            position: `${POSITION_PREFIX}publish@${versions.join(",")}`,
        };

        return [syncing, store, publishing, ...own, ...packages];
    }

    /** Run the store's jobs in one loop until stopped, updating it as the jobs change. */
    run(
        signal: AbortSignal,
        options: {
            /** Set a wake-up for the earliest due key, so an evicted instance runs it. */
            readonly alarm?: Alarm;
            /** Read the process's own job sets, run beside the store's, again at each update. */
            readonly sets?: () => readonly ControllerSet[];
        } = {},
    ): Promise<void> {
        // run outside the span of the starter
        const { telemetry } = this.environment;

        return Telemetry.detach(telemetry, () => this.#control(signal, options));
    }

    /** Run the loop over the jobs and the search index until stopped. */
    async #control(
        signal: AbortSignal,
        options: NonNullable<Parameters<ObjectStore["run"]>[1]>,
    ): Promise<void> {
        // complete each set's position name by what its jobs read beyond the log
        const read = {
            store: import.meta.destack.package.version,
            configuration: this.#configuration,
        };
        const digest = await Digest.json(read, this.environment.crypto);

        // take the reload signal before reading the jobs, so a reload meanwhile updates them again
        this.#reloading = new AbortController();

        // create the loop over the jobs, dropping the positions of sets it does not run
        await this.#readKindSets(digest);
        const sets = [...this.#controlSets(digest, options.sets), ...this.#servedKindSets()];
        const loop = new ControlLoop(
            this.database,
            sets,
            options.alarm === undefined ? {} : { alarm: options.alarm },
        );
        await this.#dropPositions(sets);
        await this.dropFollowers();
        this.#settleUpdates();

        // run it, ending the updates once it ends
        const ended = new AbortController();
        await using tasks = new TaskGroup(signal);
        tasks.run(async (running) => {
            try {
                await loop.run(running);
            } finally {
                this.#loop = Promise.withResolvers();
                ended.abort();
            }
        });
        tasks.run(async (running) => {
            await Promise.race([this.#awaitOpen?.(), waitAborted(running)]);
            await this.searchIndex.run(running);
        });
        this.#loop.resolve({ loop, stopping: signal, stopped: waitAborted(ended.signal) });

        // update the loop as the jobs change, until it ends
        const ending = AbortSignal.any([signal, ended.signal]);
        while (!ending.aborted) {
            // wait for a reload
            await waitAborted(ending, this.#reloading.signal);
            if (ending.aborted) {
                break;
            }

            // run the new jobs at once, as the old ones work for what the store served before
            this.#reloading = new AbortController();
            const own = this.#controlSets(digest, options.sets);
            loop.update([...own, ...this.#servedKindSets()]);

            // read the jobs its builds declare, unless the loop ends meanwhile
            await this.#readKindSets(digest);
            if (ending.aborted) {
                break;
            }

            // add them to the same sets, which may still start, then drop the positions it no longer runs
            const updated = [...own, ...this.#servedKindSets()];
            loop.update(updated);
            await this.#dropPositions(updated);
            await this.dropFollowers();
            this.#settleUpdates();
        }
        await tasks.join();
        signal.throwIfAborted();
    }

    /** Settle the waiters for updates once no reload asks for another. */
    #settleUpdates(): void {
        if (!this.#reloading.signal.aborted) {
            this.#updating?.resolve();
            this.#updating = undefined;
        }
    }

    /** Read the store's job sets and the process's. */
    #controlSets(
        digest: string,
        process: (() => readonly ControllerSet[]) | undefined,
    ): ControllerSet[] {
        // complete the positions of the sets that list by the digest, and wait for replicas in the process's sets
        return [
            ...this.control().map((set) =>
                set.position === undefined ||
                set.projections.some((each) => each.keys === "changed")
                    ? set
                    : { ...set, position: `${set.position}:${digest}` },
            ),
            ...(process?.() ?? []).map((set) => this.#synced(set)),
        ];
    }

    /** List the jobs the builds declare as last read, for the packages still served. */
    #servedKindSets(): ControllerSet[] {
        const served = new Set(this.#catalog.served);

        return this.#kindSets
            .filter(({ entries }) => entries.every((entry) => served.has(entry)))
            .map(({ set }) => set);
    }

    /** Read the jobs of each served build's declarations, leaving out a build that fails. */
    async #readKindSets(digest: string): Promise<void> {
        // list the kinds the served packages define
        const { served } = this.#catalog;
        const kinds = served.flatMap((entry) =>
            (entry.definition.kinds ?? []).map((each) => ({ ...each, owner: entry })),
        );

        // build each build's jobs as one set
        const built = served
            .filter(({ source }) => !("kind" in source) || source.kind !== "local")
            .map(async (entry) => {
                const build = ObjectStore.#build(entry.source);
                try {
                    // build the jobs of its declarations of each kind
                    const jobs = await Promise.all(
                        kinds.map(async ({ kind, owner, controllers }) =>
                            (await kind.read(build)).map(({ description }) => ({
                                owner,
                                ...controllers(this, description),
                            })),
                        ),
                    );
                    const declared = jobs.flat();
                    if (declared.length === 0) {
                        return [];
                    }

                    // refuse a name that a job reads and its tables do not log
                    for (const { controllers, projections } of declared) {
                        for (const job of [...controllers, ...projections]) {
                            ControlLoop.check(job);
                        }
                    }

                    // keep the running ones of the same packages
                    const entries = [...new Set([entry, ...declared.map((each) => each.owner)])];
                    const known = this.#kindSets.filter(
                        (each) =>
                            each.entries.length === entries.length &&
                            each.entries.every((other, index) => other === entries[index]),
                    );
                    if (known.length > 0) {
                        return known;
                    }

                    // run them once synced and the installations of both packages activated
                    const version = build.manifest.lists.declarations.digest;
                    const position = `${entry.package.id}/declared@${version}`;
                    const jobSets = ObjectStore.#setsOf(
                        {
                            controllers: declared.flatMap((each) => each.controllers),
                            projections: declared.flatMap((each) => each.projections),
                            cursors: [],
                        },
                        { release: `${position}:${digest}`, changes: position },
                        async (signal) => {
                            if (this.subscriber !== undefined) {
                                await this.#waitReady(signal);
                            }
                            for (const { server } of entries) {
                                await server?.activation?.(signal);
                            }
                        },
                    );

                    return jobSets.map((set) => ({ entries, set }));
                } catch (error) {
                    // report the package whose declarations fail, running the others' jobs
                    this.instruments.captureException(error, {
                        isEscaped: false,
                        attributes: { "destack.package.name": entry.package.name },
                    });

                    return [];
                }
            });

        // take them once every build is read
        this.#kindSets = (await Promise.all(built)).flat();
    }

    /** Drop the saved positions of sets the loop no longer runs. */
    async #dropPositions(sets: readonly ControllerSet[]): Promise<void> {
        const running = new Set(sets.flatMap((set) => set.position ?? []));
        for (const name of await this.database.log.checkpoints(POSITION_PREFIX)) {
            if (!running.has(name)) {
                await this.database.log.drop(name);
            }
        }
    }

    /** Drop the follower rows of queries the types refuse. */
    async dropFollowers(): Promise<void> {
        // find the rows of a refused query
        const rows = await this.database.snapshot().read(shapeFollower).findMany();
        const dropped = rows.filter(({ scope, queries }) => {
            const named = Object.fromEntries(ObjectStore.#queries(queries).entries());

            return this.followed.queries(named, [scope]).isRefused;
        });
        if (dropped.length === 0) {
            return;
        }

        // log their types
        const names = dropped.flatMap((row) =>
            ObjectStore.#queries(row.queries).map((query) => query.object),
        );
        this.instruments.log.info("destack.object.followers.dropped", {
            "destack.object.followers.types": [...new Set(names)].toSorted(),
        });

        // delete them in one transaction
        await this.database.transaction(async (transaction) => {
            for (const row of dropped) {
                await transaction
                    .delete(shapeFollower)
                    .where(ObjectStore.#isFollower(row))
                    .execute();
            }
        });
    }

    /** Settle once the running loop has no key due now or running, or at a deadline. */
    async idle(deadline?: number): Promise<void> {
        // wait for a running loop, up to the deadline
        const passed = new AbortController();
        const timeout =
            deadline === undefined
                ? new Promise<undefined>(() => {})
                : this.clock
                      .sleep(deadline - this.clock.now(), passed.signal)
                      .then(() => undefined);
        const running = await Promise.race([this.#loop.promise, timeout]);
        passed.abort();
        if (running === undefined) {
            return;
        }

        // wait for it, then again once it runs the jobs a reload asked for
        await running.loop.idle(deadline);
        const updating = this.#updating;
        if (updating !== undefined && !running.stopping.aborted) {
            await Promise.race([updating.promise, running.stopped]);
            await this.idle(deadline);
        }
    }

    /** Run a process's job set once the replicas are synced and its own activation settles. */
    #synced(set: ControllerSet): ControllerSet {
        // run it at once without replicas
        const { subscriber } = this;
        if (subscriber === undefined) {
            return set;
        }
        const { activation } = set;

        return {
            ...set,
            activation: async (signal) => {
                await this.#waitReady(signal);
                await activation?.(signal);
            },
        };
    }

    /** List the cursor and controller syncing the store's replicas. */
    syncing(): ControllerSet {
        const { subscriber } = this;

        return subscriber === undefined
            ? { controllers: [], projections: [], cursors: [] }
            : {
                  controllers: [this.sink.controller(subscriber), this.sink.lapse()],
                  projections: [],
                  cursors: [
                      this.sink.cursor(subscriber),
                      ...(this.storage === undefined ? [] : [this.sink.budget(this.storage.rows)]),
                  ],
              };
    }

    /** Split jobs into the set of a release, and one set for each that continues past it. */
    static #setsOf(
        jobs: ObjectControllerSet,
        position: {
            /** The position of the jobs that list every key at a release. */
            readonly release: string;
            /** The prefix of the positions of the jobs that follow changes. */
            readonly changes: string;
        },
        activation: NonNullable<ControllerSet["activation"]>,
    ): ObjectControllerSet[] {
        const following = jobs.projections.filter((each) => each.keys === "changed");
        const listing = jobs.projections.filter((each) => each.keys !== "changed");

        return [
            {
                ...jobs,
                projections: listing,
                activation,
                position: `${POSITION_PREFIX}${position.release}`,
            },
            ...following.map((each) => ({
                controllers: [],
                projections: [each],
                cursors: [],
                activation,
                position: `${POSITION_PREFIX}${position.changes}/${each.name}`,
            })),
        ];
    }

    /** List the jobs of a package's types. */
    #objectControl(packageId: PackageId): ObjectControllerSet {
        // select the types
        const selected = [...this.objects, ...this.#catalog.provisioned].filter(
            (object) => object.package.id === packageId,
        );

        // work the controllers with a condition by their rows, the ones without by key
        const declared = selected.flatMap((object) =>
            [...object.controllers, ...object.traitControllers()].map((each) => ({
                object,
                controller: each,
            })),
        );

        return {
            controllers: declared.flatMap(({ object, controller }) =>
                "when" in controller ? [ObjectController.control(this, object, controller)] : [],
            ),
            projections: declared.flatMap(({ object, controller }) =>
                "when" in controller ? [] : [ObjectController.project(this, object, controller)],
            ),
            cursors: selected.flatMap((object) => object.cursors.map((cursor) => cursor(this))),
        };
    }

    /** List the store's controllers over its own tables, from blobs to its branch. */
    #storeControllers(): Controller[] {
        const isSettled = this.objects.some((object) =>
            Object.values(object.methods).some((method) => Method.settles(method)),
        );

        return [
            ...this.blobs.controllers(),
            ...(this.#journal === undefined ? [] : this.#journal.events.controllers()),
            ...(this.directory === undefined
                ? []
                : [Reservation.controller(this, this.directory.claim, this.directory.home)]),
            ...(isSettled ? [Settlement.controller(this)] : []),
            ...(this.branch === undefined
                ? []
                : [
                      ObjectController.control(
                          this,
                          this.branch.object,
                          this.branch.controller(this.objects),
                      ),
                  ]),
        ];
    }

    /** Read the object a `get` call names, with its rollups. */
    get(call: MethodCall): ReturnType<typeof lists.get> {
        return lists.get(call);
    }

    /** Read a page of a `list` call's rows, or its aggregate groups. */
    list(call: MethodCall): ReturnType<typeof lists.list> {
        return lists.list(call);
    }

    /** Open the audience of a scope's reader or of a fixed authorization, at a moment if given. */
    async audience(
        scope: string,
        reader: AccessContext | Authorization,
        storage: ObjectStorage = "durable",
        moment?: Moment,
    ): Promise<Follower> {
        return reader instanceof Authorization
            ? await Follower.bound(this, scope, reader, storage, moment)
            : await Follower.of(this, scope, reader, { storage });
    }

    /** Resolve a caller's access in a scope at the store's time, inside its principal's scopes. */
    async authorize(
        transaction: Transaction,
        scope: string,
        caller: AccessContext,
        options: AuthorizeOptions = {},
    ): Promise<Authorization> {
        // refuse a caller while the store answers others alone, but no call of a running one
        const { isNested = false, mode = "read" } = options;
        const refusal = isNested ? undefined : this.#refuse?.(caller, mode);
        if (refusal !== undefined) {
            throw refusal;
        }

        // place the caller in its request's scopes, at the work's time
        const { request, within, at } = options;
        const now = options.now ?? this.clock.now();
        const placed: AccessContext = {
            ...caller,
            ...(within === undefined
                ? {}
                : { placement: within.map((inside) => ({ ...inside, relation: CONTAINED })) }),
            now,
            ...(request === undefined ? {} : { request }),
        };

        // resolve its access, reading the scopes its principal's row places it inside unless given
        const snapshot = at === undefined ? transaction.view() : this.feed.at(at);
        const reader =
            within === undefined
                ? (view: Snapshot) => this.source.within(caller.subject, view)
                : async () => [];
        const resolve = () => this.authorizer.resolve(snapshot, scope, placed, { within: reader });

        // wait for stale access replicas in a reading transaction, then resolve again
        const access = await resolve().catch(async (error: unknown) => {
            if (!transaction.isReading || !ObjectStore.#isStale(error)) {
                throw error;
            }
            await this.waitAccess(scope, caller.subject, options.signal);

            return await resolve();
        });

        return new Authorization(this.authorizer, transaction, () => placed, this.environment, {
            resolved: access,
            within: reader,
        });
    }

    /** Report whether an error refuses a stale access replica. */
    static #isStale(error: unknown): boolean {
        return accessControl.AccessError.is(error) && error.reason === "REPLICA_UNAVAILABLE";
    }

    /** Wait up to a lag for a scope chain's access replicas to go live, then refuse a stale one. */
    async waitAccess(scope: string, subject: Subject, signal?: AbortSignal): Promise<void> {
        const links = await Scope.chain(this.database.snapshot(), scope);
        const chain = [scope, ...links.map((link) => link.object.id)];
        await this.authorizer.waitLive(this.database, chain, subject, signal);
    }

    /** The space-wide and type-scoped search index over `search_document`. */
    get searchIndex(): SearchIndex {
        this.#search ??= new SearchIndex(
            this.database,
            this.objects,
            this.environment.clock,
            (packageId) => [...this.#missing.values()].includes(packageId),
            (caller, scope) => this.authorize(Transaction.reading(this.database), scope, caller),
            (authorization, scope, object, listing) =>
                this.#listed(authorization, scope, object, listing),
        );

        return this.#search;
    }

    /** List the identifiers of a type's objects in a scope, the last edited first. */
    async #listed(
        authorization: Authorization,
        scope: string,
        object: ObjectType,
        { where, limit, includeArchived, includeDeleted }: ObjectListing,
    ): Promise<readonly string[]> {
        // read them as a list does, by what the caller may read
        const { phases } = object.lifecycle;
        const query = {
            where,
            limit,
            orderBy: { updatedAt: "desc", id: "desc" },
            ...(includeArchived && phases.includes("archived")
                ? { archived: "include" as const }
                : {}),
            ...(includeDeleted && phases.includes("trashed")
                ? { deleted: "include" as const }
                : {}),
        } as const;
        const listed = this.graph(object).read(object, query, [scope]);
        const audience = await this.audience(scope, authorization, object.storage);
        const items = await this.feed.read({ listed }, audience, undefined, async (reading) =>
            reading.read("listed"),
        );

        return items.map(({ row }) => schema.string().parse(row["id"]));
    }

    /** Search indexed objects in a scope, returning authorized hits in ranked order. */
    search(
        caller: AccessContext,
        scope: string,
        text: string,
        options: SearchOptions,
    ): Promise<SearchResult> {
        // search the scope's types when the options give none
        const types = options.types ?? this.objects.filter((type) => type.isSearchableIn(scope));

        return this.searchIndex.search(caller, scope, text, { ...options, types });
    }

    /** Check a subject's permission on an object, with why it holds or fails. */
    async check(caller: AccessContext, request: CheckRequest): Promise<Explanation> {
        // explain by the object type's policy in the object's scope
        const object = this.requireType(request.object);
        const authorization = await this.authorize(
            Transaction.reading(this.database),
            request.scope,
            caller,
        );

        return await authorization.explain(
            object,
            { ...request.object, scope: request.scope },
            request,
        );
    }

    /** Authorize a caller for work this store serves: an unmoved scope, in its partition. */
    async authorizeHere(
        transaction: Transaction,
        scope: string,
        caller: AccessContext,
        options: AuthorizeHereOptions = {},
    ): Promise<Authorization> {
        // resolve its access, then require a scope this store serves for the calls
        const { calls = [], ...authorizing } = options;
        const isWriting = calls.some(({ object, name }) => {
            const method = object.method(name);

            return method.mutates || method.isWriting === true;
        });
        const authorization = await this.authorize(transaction, scope, caller, {
            ...authorizing,
            mode: isWriting ? "write" : "read",
        });
        this.#requireHere(authorization, calls);

        return authorization;
    }

    /** Require a scope this store serves, moved only for moving calls, and the calls' methods. */
    #requireHere(
        authorization: Authorization,
        calls: readonly { readonly object: ObjectType; readonly name: string }[],
    ): void {
        authorization.requireHere(
            calls.map(({ object, name }) => object.permission(object.method(name).permission)),
            this.#partitionOf(),
            calls.length === 0 ? undefined : (this.space ?? this.principal.id),
        );
        authorization.requireMethods(calls);
    }

    /** Enter a scope to read or write, requiring it and waiting for the writes the caller saw. */
    async enter(context: RequestContext, scope: string, mutates: boolean): Promise<void> {
        // refuse a change to a caller whose credential lets it read alone
        if (mutates) {
            ObjectStore.#requireWrite(context, scope);
        }

        // follow the caller's row where it is missing
        await this.source.followPrincipal(context.access(scope).subject, context.drain);

        // enter the requested scope, or any without one, at once without watermarks to wait for
        const requested = context.scope;
        const { watermarks } = context.bookmark;
        const isRequested = requested === undefined || requested === scope;
        if (isRequested && watermarks.length === 0) {
            return;
        }

        // refuse a scope outside the request's scope, letting reads reach its ancestors
        if (!isRequested) {
            const rows = await Scope.read(this.database.snapshot(), [scope, requested]);
            const row = rows.find((each) => each.scope === scope);
            const outer = rows.find((each) => each.scope === requested);
            const isInside = row !== undefined && Scope.within(row, requested);
            const isReplicated = !mutates && outer !== undefined && Scope.within(outer, scope);
            if (!isInside && !isReplicated) {
                throw ObjectError.of(
                    "SCOPE_OUTSIDE_REQUEST_NOT_FOUND",
                    `scope '${scope}' in the request's scope not found`,
                );
            }
        }

        // wait for each of the caller's watermarks this store has a history of, read your writes
        const known = await Promise.all(
            watermarks.map(async (entry) =>
                (await this.history(entry)).kind === "unknown" ? [] : [entry],
            ),
        );
        const { telemetry } = this.database.state.environment;
        SpanPath.add(telemetry.context.active(), {
            "destack.bookmark.watermarks.unknown": watermarks.length - known.flat().length,
        });
        await this.waitWatermarks(known.flat(), context.drain);
    }

    /** Refuse a change to a scope by a caller whose credential or request lets it read alone. */
    static #requireWrite(context: RequestContext, scope: string): void {
        if (context.isReadOnly) {
            throw ObjectError.of(
                "WRITE_DENIED",
                `write to scope '${scope}' is forbidden: the caller's credential reads alone`,
            );
        }
    }

    /** Wait until a scope's chain replicas have their homes' commits, refusing other homes. */
    async #waitHomes(
        context: RequestContext,
        scope: string,
        homes: readonly Watermark[],
    ): Promise<void> {
        // require homes along the scope's chain
        const chain = await this.#chainIds(scope);
        const outside = homes.find((home) => !chain.has(home.scope));
        if (outside !== undefined) {
            throw ObjectError.of(
                "SCOPE_OUTSIDE_CHAIN_INVALID",
                `scope '${outside.scope}' is invalid: outside the scope chain of '${scope}'`,
            );
        }

        // wait for each home's commit
        await this.waitWatermarks(homes, context.drain);
    }

    /** Read a scope and the scopes enclosing it, by identifier. */
    async #chainIds(scope: string): Promise<Set<string>> {
        const chain = await Scope.chain(this.database.snapshot(), scope);

        return new Set([scope, ...chain.map((link) => link.object.id)]);
    }

    /** Wait until the log or the replicas have each watermark. */
    async waitWatermarks(watermarks: readonly Watermark[], signal: AbortSignal): Promise<void> {
        // wait until the deadline
        const { telemetry } = this.database.state.environment;
        const deadline = Deadline.request(telemetry.context.active(), this.clock);
        const waited = AbortSignal.any([signal, deadline.signal]);
        for (const watermark of watermarks) {
            await this.wait(watermark, waited).catch(async (error: unknown) => {
                // rethrow a cancel, and explain a passed deadline
                if (!Deadline.isPassed(deadline.signal)) {
                    throw error;
                }

                // refuse an unknown scope
                const history = await this.history(watermark);
                if (history.kind === "unknown") {
                    throw ObjectError.of(
                        "HOME_OR_REPLICA_NOT_FOUND",
                        `home or replica of '${watermark.scope}' here not found`,
                    );
                }

                // refuse a late watermark
                throw ObjectError.of("REPLICA_UNAVAILABLE", await this.#late(watermark, history), {
                    retryAfter: REPLICA_RETRY_MILLISECONDS,
                    cause: error,
                });
            });
        }
    }

    /** Describe why a watermark is late. */
    async #late(watermark: Watermark, history: WatermarkHistory): Promise<string> {
        // report the log
        const { scope, sequence } = watermark;
        if (history.kind !== "replicated") {
            const head = await this.database.log.position();

            return `log of '${scope}' is unavailable: at sequence ${head.sequence} and the call needs sequence ${sequence}`;
        }

        // find the first late replica
        const replicas = history.followed.length > 0 ? history.followed : history.including;
        const [late] = sync.ReplicaSet.late(
            await new sync.ReplicaSet(this.database).homes(replicas),
            watermark,
        );

        // report a replica without a position yet
        if (late?.home === undefined) {
            return late === undefined
                ? `replica of '${scope}' is unavailable: follows another log than the call's`
                : `replica '${late.name}' of '${scope}' is unavailable: missing position yet and the call needs sequence ${sequence}`;
        }

        // report the late replica's position and its last page
        const marked = new sync.ReplicaSet(this.database).marked(late.name, late.scope);
        const silence =
            marked === undefined
                ? "no page since this process started"
                : "failure" in marked
                  ? `its follow failed: ${marked.failure.message}`
                  : `its last page ${this.clock.now() - marked.at} ms ago`;

        return `replica '${late.name}' of '${scope}' is unavailable: at sequence ${late.home.sequence}, ${silence}, and the call needs sequence ${sequence}`;
    }

    /** Read the position of the latest change in a scope's chain, which its readers see. */
    async watermark(scope: string): Promise<Watermark> {
        // reuse the watched head when this store's last commit wrote to the scope and no commit followed
        const last = this.#lastCommit;
        if (last !== undefined && last.scopes.has(scope)) {
            const head = await this.database.log.peek();
            if (
                head !== undefined &&
                head.log === last.position.log &&
                head.epoch === last.position.epoch &&
                head.sequence === last.position.sequence
            ) {
                return { scope, ...last.position };
            }
        }
        const chain = await Scope.chain(this.database.snapshot(), scope);
        const scopes = chain.map((link) => link.object.id);

        return { scope, ...(await this.database.log.latest(this.feed.tables, scopes)) };
    }

    /** Decide where a watermark's history is here: local log, an older one, replicas, or none. */
    async history(watermark: Watermark): Promise<WatermarkHistory> {
        // take the local log's current epoch for a scope the store serves, refusing an earlier one
        const { database } = this;
        const head = await database.log.position();
        const isHome = await this.authorizer.chain.isHome(database.snapshot(), watermark.scope);
        const isServed = isHome || watermark.scope === this.scope;
        if (isServed && watermark.log === head.log) {
            return { kind: watermark.epoch === head.epoch ? "local" : "stale" };
        }
        // refuse another log for a scope homed here
        else if (isHome) {
            return { kind: "stale" };
        }

        // find the replicas of the scope
        const including = await new sync.ReplicaSet(database).including([watermark.scope]);
        const followed = (await this.sink.followed())
            .filter(({ replica }) => replica.contains(watermark.scope))
            .map((entry) => entry.subscription);

        return including.length === 0 && followed.length === 0
            ? { kind: "unknown" }
            : { kind: "replicated", including, followed };
    }

    /** Wait until the log or the replicas have a watermark. */
    async wait(watermark: Watermark, signal: AbortSignal): Promise<void> {
        const history = await this.history(watermark);

        // wait on the log
        if (history.kind === "local") {
            await this.database.log.wait(watermark.sequence, signal);
        }
        // refuse a lost history
        else if (history.kind === "stale") {
            throw DatabaseError.of(
                "EPOCH_CONFLICT",
                `cannot read '${watermark.scope}' at the watermark: history gone`,
            );
        }
        // wait on the followed replicas
        else if (history.kind === "replicated" && history.followed.length > 0) {
            await this.sink.wait(watermark, history.followed, signal);
        }
        // wait on the other replicas
        else {
            await new sync.ReplicaSet(this.database).wait(watermark.scope, watermark, signal);
        }
    }

    /** Find how this store implements a type, absent for a type it does not serve. */
    findImplementation(object: ObjectType): ObjectTypeImplementation | undefined {
        return this.#catalog.installed.get(ObjectTypeReference.key(object.typeReference));
    }

    /** Read how this store implements a type, refusing one it does not serve. */
    implementation(object: ObjectType): ObjectTypeImplementation {
        const served = this.findImplementation(object);
        if (served === undefined) {
            throw new TypeError(`nothing serves ${object.name} in this store`);
        }

        return served;
    }

    /** Read the package whose code implements a served type, refusing an unserved one. */
    implementer(object: ObjectType): PackageId {
        return this.implementation(object).package.id;
    }

    /** Read the package implementing a type here, as its calls' audit records it. */
    #implementing(object: ObjectType): PackageVersion {
        // take the installed implementer, or the declaring package in a store serving no installations
        const served = this.#catalog.installed.get(ObjectTypeReference.key(object.typeReference));

        return served?.package ?? object.package;
    }

    /** Read the memory store with the ephemeral objects, failing without one. */
    requireEphemeral(): EphemeralStorage {
        if (this.ephemeral === undefined) {
            throw ObjectError.of(
                "EPHEMERAL_STORAGE_NOT_FOUND",
                "ephemeral storage in this store not found",
            );
        }

        return this.ephemeral;
    }

    /** Execute ephemeral calls of a request in one transaction as their writer. */
    async #mutateEphemeral(
        calls: readonly { object: ObjectType; name: string; input: JsonObject }[],
        scope: string,
        caller: AccessContext,
        requestId: string,
        writerId: string | undefined,
    ): Promise<unknown[]> {
        // require the writer of the rows
        if (writerId === undefined) {
            throw ObjectError.of(
                "WRITER_REQUIRED",
                "writer is required: only a writer can write ephemeral objects",
            );
        }

        // allow the caller, then commit the calls in order as the writer
        const reading = Transaction.reading(this.database);
        const authorization = await this.authorizeHere(reading, scope, caller, { calls });

        return this.requireEphemeral().write(
            EphemeralStorage.writerKey(caller, writerId),
            async (transaction) => {
                const executed: unknown[] = [];
                for (const call of calls) {
                    executed.push(
                        await this.#execute(
                            transaction,
                            authorization,
                            call.object,
                            call.name,
                            call.input,
                            caller,
                            { writerId, requestId },
                        ),
                    );
                }

                return executed;
            },
        );
    }

    /** Refuse calls past their methods' rates before their work, saying when one is due. */
    async #limit(
        calls: readonly {
            readonly object: ObjectType;
            readonly name: string;
            readonly input: unknown;
        }[],
        scope: string,
        caller: AccessContext,
    ): Promise<void> {
        // take a token of each limited method's rate for the call's key
        const now = this.clock.now();
        for (const { object, name, input } of calls) {
            const limits = object.methods[name]?.limits;
            const rate = limits?.rate;
            if (rate !== undefined) {
                const key = Limits.key(limits?.key, {
                    scope,
                    caller: caller.subject,
                    input: schema.json().parse(input),
                });
                const label = `method:${object.package.name}/${object.name}.${name}`;
                const retryAfter = await Limits.take(this.database, label, key, rate, now);
                if (retryAfter !== undefined) {
                    throw ObjectError.of(
                        "RATE_EXHAUSTED",
                        `'${object.name}.${name}' exceeds its limit of ${rate.count} calls per ${Duration.milliseconds(rate.every)} ms`,
                        { retryAfter },
                    );
                }
            }
        }
    }

    /** Resolve a recorded call against the served types. */
    #resolve(
        entry: sync.Call,
        mutates: boolean,
        site: CallSite,
    ): ReturnType<typeof ObjectType.resolve> {
        return ObjectType.resolve(
            this.#callable(entry, mutates, this.replicas),
            entry,
            mutates,
            site,
        );
    }

    /** List the types a call may resolve to: the served ones, and the replicas for a query. */
    #callable(
        entry: sync.Call,
        mutates: boolean,
        refused: readonly ObjectType[],
    ): readonly ObjectType[] {
        // refuse a type the store lacks as starting while its package's installation does
        const callable = mutates ? this.objects : this.#queryable;
        const isServed = ObjectType.find(callable, entry) !== undefined;
        if (!isServed) {
            this.requireServer({ packageId: entry.type.packageId, type: entry.type.type });
        }

        // refuse a change of a type only replicated here, which its home changes
        const replicated = ObjectType.find(refused, entry);
        if (mutates && !isServed && replicated !== undefined) {
            throw ObjectError.of(
                "REPLICA_BLOCKED",
                `cannot change '${replicated.name}' rows: replicas here, so send changes to their home`,
            );
        }

        return callable;
    }

    /** Read a procedure call's scope: a method's, else the decided target's or context's. */
    #procedureScope(
        context: ProcedureContext<RequestContext>,
        routed: readonly ObjectType[],
    ): string | undefined {
        // read the scope field of the object the package routes the call to
        const object = routed.find((each) => each.key === context.path[0]);
        const [, name] = context.path;
        const input =
            context.input === undefined ? undefined : PROCEDURE_INPUT.parse(context.input);
        const field = object?.route.field;
        const named = field === undefined ? undefined : input?.[field];

        // read a named scope as the call does, else the target's or the request's
        if (
            object !== undefined &&
            name !== undefined &&
            input !== undefined &&
            typeof named === "string"
        ) {
            return this.#readScope(object, name, schema.jsonObject().parse(input));
        }

        return context.request.target?.scope ?? context.request.scope;
    }

    /** Build one method context with its permitted target at the given revision. */
    async #context(
        transaction: Transaction,
        authorization: Authorization,
        object: ObjectType,
        name: string,
        input: JsonObject,
        caller: AccessContext,
        options: Pick<
            CallOptions,
            "as" | "author" | "times" | "expansion" | "requestId" | "parentId"
        > = {},
    ): Promise<{
        context: MethodCall;
        method: Method;
        scope: string;
        targetId: string | undefined;
    }> {
        // refuse executing row changes to replicas, which their home writes and this store predicts
        const method = object.method(name);
        const scope = this.#readScope(object, name, input);
        if (method.mutates && (await this.isReplica(object, transaction.view(), scope))) {
            throw ObjectError.of(
                "REPLICA_BLOCKED",
                `cannot change ${object.name} rows of '${scope}': replicas here, so send changes to their home`,
            );
        }

        // parse the input and build the call in its scope as the installation serving its type
        const { database } = transaction;
        const { fields, id, keyed, revision, at, branch } = ObjectStore.#fields(
            object,
            name,
            input,
        );

        // require the type in the call's scope
        if (fields["scope"] !== EVERY_SCOPE) {
            authorization.requireScopeOf(object);
        }

        // find the position to read or revert at, which an identifier gives through its version
        const versionId = typeof at === "string" ? at : undefined;
        const version =
            versionId === undefined
                ? undefined
                : await TrackedHistory.version(
                      VersionId.parse(versionId),
                      this.objects,
                      authorization,
                      scope,
                  );
        const position = version === undefined ? at : version.position;
        const isReverted = method.kind === "revert";
        const snapshot = isReverted
            ? undefined
            : await this.#view(database, authorization, scope, position, branch);
        const view = snapshot ?? transaction.view();
        const moment =
            isReverted && position !== undefined ? { at: LogPosition.parse(position) } : {};
        const resolved = await object.resolve(name, { ...fields, ...moment }, scope, view);
        const targetId = await ObjectStore.#targetId(object, name, { id, keyed }, scope, view);

        // refuse the version of another object
        if (version !== undefined && method.kind !== "list" && version.parent.id !== targetId) {
            throw ObjectError.of(
                "VERSION_INVALID",
                `version '${versionId}' is invalid: it is of another object`,
            );
        }

        // run in the caller's transaction
        const execution: Execution = {
            kind: "store",
            store: this,
            authorization,
            transaction,
            ...(snapshot === undefined ? {} : { view: snapshot }),
            callId: Identifier.create("call", this.environment),
            ...(options.parentId === undefined ? {} : { parentId: options.parentId }),
            isPredicted: false,
        };
        const { now } = authorization.access.context;
        const acting =
            options.as === undefined
                ? caller.now === now
                    ? caller
                    : { ...caller, now }
                : AccessContext.of(await Grant.chain(transaction.view(), options.as, now), now);
        const context: MethodCall = new MethodCall({
            object,
            name,
            method,
            scope,
            chain: authorization.chain,
            input: resolved,
            id: targetId,
            target: undefined,
            prepared: undefined,
            caller: acting,
            ...(options.author === undefined ? {} : { author: options.author }),
            ...(options.times === undefined ? {} : { times: options.times }),
            ...(options.expansion === undefined ? {} : { expansion: options.expansion }),
            ...(options.requestId === undefined ? {} : { requestId: options.requestId }),
            location: execution,
            relations: this.graph(object),
            replicas: this.replicas,
        });

        // load the permitted target at the given revision
        const target = await ObjectStore.#load(context, { id, targetId, revision }, snapshot);

        return {
            context: target === undefined ? context : context.with({ target }),
            method,
            scope,
            targetId,
        };
    }

    /** Predict calls and their nested calls over the replica in one transaction. */
    #predictor(
        transaction: Transaction,
        requestId: string,
        given: {
            readonly targets?: ReadonlyMap<string, Row>;
            readonly requests?: ReadonlyMap<string, readonly StoredStep[]>;
        },
        nested: NestedCall[],
    ): Run {
        const runner =
            (parentId: Identifier<"call"> | undefined): Run =>
            async (entry, caller, _effect, site) => {
                // resolve the call's type and method
                const { object, name, input } = ObjectType.resolve(
                    [...this.objects, ...this.replicas],
                    entry,
                    true,
                    site,
                );
                const method = object.method(name);
                const isNested = parentId !== undefined;

                // leave an unpredicted call to its home
                if (!method.isPredicted && !isNested) {
                    return undefined;
                }
                // refuse an unpredicted nested call
                else if (!method.isPredicted) {
                    throw new TypeError(
                        `cannot predict '${object.name}.${name}' inside a predicted call: it is unpredicted`,
                    );
                }
                // execute a predicted one over the replica, leaving the caller's access to its home
                else {
                    const context = await this.#predictedContext(
                        transaction,
                        this.served(object),
                        name,
                        input,
                        caller,
                        requestId,
                        { ...given, ...(isNested ? { parentId } : {}) },
                    );

                    // run the call, recording a nested one at its start
                    const at = nested.length;
                    const before: Row | undefined = context.target;
                    const running = context.with({ run: runner(context.execution.callId) });
                    const result = await running.attempt(() => method.execute(running));
                    if (isNested) {
                        const isRow = method.result === "object" && result !== undefined;
                        const after = isRow
                            ? object.table[TABLE].row(Row.parse(result))
                            : undefined;
                        nested.splice(at, 0, { call: entry, object, before, after, result });
                    }

                    return result;
                }
            };

        return runner(undefined);
    }

    /** Build a predicted call's context over the replica. */
    async #predictedContext(
        transaction: Transaction,
        object: ObjectType,
        name: string,
        input: JsonObject,
        caller: AccessContext,
        requestId: string,
        given: {
            readonly targets?: ReadonlyMap<string, Row>;
            readonly requests?: ReadonlyMap<string, readonly StoredStep[]>;
            readonly parentId?: Identifier<"call">;
        },
    ): Promise<MethodCall> {
        // parse the input, resolving the target's key, as the home does
        const method = object.method(name);
        const scope = this.#readScope(object, name, input);
        const { fields, id, keyed, revision } = ObjectStore.#fields(object, name, input);
        const view = transaction.view();
        const resolved = await object.resolve(name, fields, scope, view);
        const targetId = await ObjectStore.#targetId(object, name, { id, keyed }, scope, view);

        // build the call in the scope's chain the store follows, writing through the transaction
        const execution: Execution = {
            kind: "store",
            store: this,
            transaction,
            callId: Identifier.create("call", this.environment),
            ...(given.parentId === undefined ? {} : { parentId: given.parentId }),
            isPredicted: true,
            ...(given.requests === undefined ? {} : { requests: given.requests }),
        };
        const context: MethodCall = new MethodCall({
            object,
            name,
            method,
            scope,
            chain: [...(await this.sink.ancestry(scope, view))],
            input: resolved,
            id: targetId,
            target: undefined,
            prepared: undefined,
            caller,
            requestId,
            location: execution,
            relations: this.graph(object),
            replicas: this.replicas,
        });

        // load and validate the target at the given revision, reusing a written or given row
        const known =
            Method.loads(method) && targetId !== undefined
                ? (transaction.changes.written(object.table, { id: targetId }) ??
                  given.targets?.get(targetId))
                : undefined;
        const target = await ObjectStore.#load(
            context,
            { id, targetId, revision },
            undefined,
            known === null ? undefined : known,
        );

        return target === undefined ? context : context.with({ target });
    }

    /** Parse a call's input by schema, splitting off routing fields and the requested view. */
    static #fields(
        object: ObjectType,
        name: string,
        input: JsonObject,
    ): {
        readonly fields: JsonObject;
        readonly id: JsonValue | undefined;
        readonly keyed: JsonObject;
        readonly revision: JsonValue | undefined;
        readonly at?: JsonValue | undefined;
        readonly branch?: JsonValue | undefined;
    } {
        // refuse input the method's schema rejects, as its procedure does
        const method = object.method(name);
        const parsed = object.input(name).safeParse(input);
        if (!parsed.success) {
            throw refuseInput(input, parsed.error.issues);
        }

        // split off the identifier, key fields, revision, scope and view options in one pass
        const field = object.route.field;
        const isViewed = method.kind === "get" || method.kind === "list";
        const keyFields = method.key ?? [];
        let id: JsonValue | undefined;
        let revision: JsonValue | undefined;
        let at: JsonValue | undefined;
        let branch: JsonValue | undefined;
        const keyed: Record<string, JsonValue> = {};
        const fields: Record<string, JsonValue> = {};
        for (const [property, value] of Object.entries(parsed.data)) {
            if (property === "id") {
                id = value;
            } else if (property === "revision") {
                revision = value;
            } else if ((isViewed || method.kind === "revert") && property === "at") {
                at = value;
            } else if (isViewed && property === "branch") {
                branch = value;
            } else if (keyFields.includes(property)) {
                keyed[property] = value;
            } else if (property !== field) {
                fields[property] = value;
            }
            // pass the wildcard to the list
            else if (value === EVERY_SCOPE) {
                fields["scope"] = EVERY_SCOPE;
            }
        }

        return isViewed
            ? { fields, id, keyed, revision, at, branch }
            : { fields, id, keyed, revision, at };
    }

    /** Name a hidden or missing target as the caller addressed it. */
    static #addressed(
        object: ObjectType,
        addressed: unknown,
        targetId: string | undefined,
        error: unknown,
    ): unknown {
        // keep the concealed denial as the cause, which callers read refusals from
        const isKeyed = typeof addressed === "string" && addressed !== targetId;
        const missing = CallError.of(error);

        return isKeyed && missing?.code === "NOT_FOUND"
            ? CallError.missing(object.name, addressed, { cause: missing.cause })
            : error;
    }

    /** Read the identifier of a call's target, by its identifier or key, else its method's key. */
    static async #targetId(
        object: ObjectType,
        name: string,
        input: { readonly id: JsonValue | undefined; readonly keyed: JsonObject },
        scope: string,
        view: Pick<Snapshot, "read">,
    ): Promise<string | undefined> {
        // address the target by a key with its identifier
        const { key } = object.method(name);
        if (key?.includes("id") === true) {
            const fields = { ...input.keyed, id: schema.string().parse(input.id) };

            return await ObjectStore.#keyHolder(object, key, fields, scope, view);
        }
        // else by its identifier, else by its method's key
        else if (input.id !== undefined) {
            return await ObjectStore.#identifier(
                object,
                schema.string().parse(input.id),
                scope,
                view,
            );
        } else if (key !== undefined) {
            return await ObjectStore.#keyHolder(object, key, input.keyed, scope, view);
        } else {
            return undefined;
        }
    }

    /** Find the object a unique key's fields address in a scope, refusing a key nobody holds. */
    static async #keyHolder(
        object: ObjectType,
        key: readonly string[],
        fields: JsonObject,
        scope: string,
        view: Pick<Snapshot, "read">,
    ): Promise<string> {
        // match the key's fields as given, each reference as one value, within the key's coverage
        const { where: covered } = object.keyOf(key);
        const values = Object.fromEntries(
            key.filter((name) => name !== "scope").map((name) => [name, fields[name]]),
        );

        // find the live holder, refusing a key nobody holds
        const equal = { scope, ...values, ...object.lifecycle.unique };
        const where = covered === undefined ? equal : { AND: [equal, covered] };
        const row = await view.read(object.table).findFirst({ where });
        if (row === undefined) {
            const addressed = Object.values(values).map((value) =>
                typeof value === "string" ? value : JSON.stringify(value),
            );
            throw CallError.missing(object.name, addressed.join(", "));
        }

        return schema.string().parse(row["id"]);
    }

    /** Read the identifier of the object a call names by its identifier or its key in a scope. */
    static async #identifier(
        object: ObjectType,
        value: string,
        scope: string,
        view: Pick<Snapshot, "read">,
    ): Promise<string> {
        // read the identifier, the key's holder or its former holder, refusing a key nobody held
        const id = await object.holder(view, scope, value);
        if (id === undefined) {
            throw CallError.missing(object.name, value);
        }

        return id;
    }

    /** Load a call's permitted target through its requested view, absent without a target. */
    static async #target(
        context: MethodCall,
        targetId: string | undefined,
        snapshot: Snapshot | undefined,
    ): Promise<Row | undefined> {
        // skip a call without a target
        const { method, object } = context;
        if (!Method.loads(method) || targetId === undefined) {
            return undefined;
        }

        // read a predefined row, which everyone may read, in any scope
        const predefined = object.predefined.find((row) => row["id"] === targetId);
        if (predefined !== undefined && !method.mutates && method.permission === "read") {
            return object.table[TABLE].record(predefined);
        }

        // read a prediction's target, leaving a missing one to its home
        if (context.isPredicted) {
            const row = await context.load(targetId, context.transaction, dataflow.EVERYONE);
            if (row === undefined) {
                throw new AbsentTarget(object.name, targetId);
            }

            return object.table[TABLE].record(row);
        }
        // read the live permitted target, or the target in the view
        else if (snapshot === undefined) {
            return context.authorization.read(context, targetId);
        } else {
            return context.authorization.readIn(context, targetId, snapshot);
        }
    }

    /** Load a call's target, refusing predefined, changed and blocked targets. */
    static async #load(
        context: MethodCall,
        address: {
            readonly id: unknown;
            readonly targetId: string | undefined;
            readonly revision: unknown;
        },
        snapshot?: Snapshot,
        row?: Row,
    ): Promise<Row | undefined> {
        // refuse writing a predefined row, then load the target
        const { object, method } = context;
        const { id, targetId, revision } = address;
        if (method.mutates && targetId !== undefined) {
            object.refusePredefined(targetId);
        }
        const target =
            Method.loads(method) && row !== undefined
                ? object.table[TABLE].record(row)
                : await ObjectStore.#target(context, targetId, snapshot).catch((error: unknown) => {
                      throw ObjectStore.#addressed(object, id, targetId, error);
                  });

        // refuse a changed revision, and a method a trashed or archived target no longer takes
        if (revision !== undefined && target?.["revision"] !== revision) {
            throw ObjectError.of(
                "REVISION_CONFLICT",
                `cannot update ${object.name}: its revision changed`,
            );
        }
        if (target !== undefined) {
            const measures = await context.measures(targetId);
            object.refuseBlocked(method, target, measures, context.now);
        }

        return target;
    }

    /** Build a read's view: the database at a position, a branch, or none for the main line. */
    async #view(
        database: DatabaseConnection,
        authorization: Authorization,
        scope: string,
        at: unknown,
        branch: unknown,
    ): Promise<Snapshot | undefined> {
        // read the live main line, or the database at the position
        if (at === undefined && branch === undefined) {
            return undefined;
        }
        const base =
            at === undefined ? database.snapshot() : database.log.at(LogPosition.parse(at));
        if (branch === undefined) {
            return base;
        }

        // require the served branch types and the caller's read of the branch
        const types = this.branch;
        if (types === undefined) {
            throw ObjectError.of(
                "BRANCHES_REQUIRED",
                "branch support is required: this store does not serve branches",
            );
        }
        const id = schema.string().parse(branch);
        const row = await database.snapshot().read(types.object.table).findFirst({ where: { id } });
        const permission = types.object.permission("read");
        const allowed =
            row === undefined
                ? []
                : (
                      await authorization.filter(
                          types.object,
                          permission,
                          [types.object.table[TABLE].row(row)],
                          { scope, snapshot: authorization.snapshot },
                      )
                  ).rows;
        if (allowed.length === 0) {
            throw ObjectError.of("BRANCH_NOT_FOUND", `branch '${id}' not found`);
        }

        return base.layer(await new Branch(types, base, id).overlay(base, this.objects));
    }

    /** Read a method about to run, refusing one that declares prepared work it never prepares. */
    static #preparing(object: ObjectType, name: string): Method {
        const method = object.method(name);
        if (method.prepared !== undefined && method.prepare === undefined) {
            throw new TypeError(
                `'${object.name}.${name}' declares prepared work but has no prepare phase`,
            );
        }

        return method;
    }

    /** Prepare a request's external work outside the transaction, skipping executed mutations. */
    async #prepare(
        calls: readonly { object: ObjectType; name: string; input: JsonObject }[],
        scope: string,
        caller: AccessContext,
        requestId: string,
        request?: RequestIdentity,
        signal?: AbortSignal,
    ): Promise<Prepared[]> {
        // skip when nothing prepares or the request executed
        const methods = calls.map((call) =>
            this.#isHomeQuery(call.object, call.object.method(call.name))
                ? call.object.method(call.name)
                : ObjectStore.#preparing(call.object, call.name),
        );
        if (
            methods.every((method) => method.prepare === undefined) ||
            (request !== undefined && (await this.journal.outcome(request)) !== undefined)
        ) {
            return calls.map(() => undefined);
        }

        // build and authorize each preparing call as the caller over a mutation that never commits
        const reading = Transaction.reading(this.database);
        const authorization = await this.authorizeHere(reading, scope, caller, {
            calls,
            ...(request === undefined ? {} : { request: request.requestId }),
            ...(signal === undefined ? {} : { signal }),
        });

        return this.#prepareEach(
            requestId,
            zip(calls, methods).map(([entry, method]) => {
                if (method.prepare === undefined) {
                    return undefined;
                }

                return async () => {
                    // build and authorize the call, hiding a denial in a scope the caller cannot see
                    const { context } = await this.#context(
                        reading,
                        authorization,
                        entry.object,
                        entry.name,
                        entry.input,
                        caller,
                        { requestId },
                    ).catch(async (error: unknown) => {
                        throw await this.#conceal(authorization, caller, undefined, error);
                    });
                    try {
                        await method.authorize?.(context);
                    } catch (error) {
                        throw await this.#conceal(authorization, caller, context.target, error);
                    }

                    return context;
                };
            }),
        );
    }

    /** Prepare a request's calls in order, reserving settlements first, rolling back on failure. */
    async #prepareEach(
        requestId: string,
        builds: readonly ((() => Promise<MethodCall>) | undefined)[],
    ): Promise<Prepared[]> {
        // prepare in order, with the reserved settlements
        const prepared: Prepared[] = [];
        const settlements: (string | undefined)[] = [];
        try {
            for (const [position, build] of builds.entries()) {
                // skip a call without external work
                if (build === undefined) {
                    prepared.push(undefined);
                    continue;
                }

                // reserve under the key of the call's place in its request before preparing
                const reserved = await this.#reserve(await build(), `${requestId}/${position}`);
                settlements.push(reserved.settlement);
                prepared.push(await this.#prepareOne(reserved.context, reserved.settlement));
            }
        } catch (error) {
            // roll back prepared work
            await this.#settle(settlements);
            throw error;
        }

        return prepared;
    }

    /** Key a call's external work, stable across retries, and reserve a settlement if needed. */
    async #reserve(
        context: MethodCall,
        key: string,
    ): Promise<{ readonly context: MethodCall; readonly settlement: string | undefined }> {
        const keyed = context.with({ idempotencyKey: key });

        return {
            context: keyed,
            settlement: Method.settles(context.method)
                ? await Settlement.reserve(this.database, keyed, key)
                : undefined,
        };
    }

    /** Run a reserved call's prepare phase, parsing its value and recording it for settlement. */
    async #prepareOne(context: MethodCall, settlement: string | undefined): Promise<Prepared> {
        // run the prepare phase the method declares
        const { method } = context;
        const declared = method.prepared;
        if (method.prepare === undefined || declared === undefined) {
            throw new TypeError(
                `'${context.object.name}.${context.name}' declares no prepared work`,
            );
        }
        const keyed = Method.requireKeyed(context.with({ run: this.#alone(context) }));
        const value: unknown = await method.prepare(keyed);

        // store the value as a settlement reads it back
        if (settlement === undefined) {
            return { context: context, value: declared.parse(value), settlement };
        }
        const recorded = schema.json().parse(value);
        await Settlement.record(this.database, settlement, context, recorded);

        return { context: context, value: declared.parse(recorded), settlement };
    }

    /** Mark the settling calls of a transaction committed. */
    async #commit(transaction: DatabaseConnection, prepared: readonly Prepared[]): Promise<void> {
        for (const work of prepared) {
            if (work?.settlement !== undefined) {
                await Settlement.commit(
                    transaction,
                    work.settlement,
                    work.context,
                    this.clock.now(),
                );
            }
        }
    }

    /** Settle each reserved settlement as recorded, skipping ones claimed elsewhere. */
    async #settle(settlements: readonly (string | undefined)[]): Promise<void> {
        for (const id of settlements) {
            if (id === undefined) {
                continue;
            }
            try {
                const now = this.clock.now();
                const claimed = await Settlement.claim(this.database, id, now);
                if (claimed !== undefined) {
                    await Settlement.settle(this, claimed, now);
                }
            } catch (error) {
                // capture a failure, leaving the settlement to its next claim
                this.instruments.captureException(error, { isEscaped: true });
            }
        }
    }

    /** Execute, redact and audit one call in a separate span. */
    #execute(
        transaction: Transaction,
        authorization: Authorization,
        object: ObjectType,
        name: string,
        input: JsonObject,
        caller: AccessContext,
        options: CallOptions,
    ): Promise<unknown> {
        const attributes = { "destack.object.type": object.name, "destack.object.method": name };

        return this.instruments.span(
            "destack.object.call",
            attributes,
            () =>
                this.#perform(
                    transaction,
                    authorization,
                    object,
                    name,
                    input,
                    caller,
                    options,
                ).catch((error: unknown) => {
                    throw object.conflict(error);
                }),
            { duration: { attributes } },
        );
    }

    /** Hide a remote caller's refusal in a scope it cannot see, unless it reads the target. */
    #conceal(
        authorization: Authorization,
        caller: AccessContext,
        target: unknown,
        error: unknown,
    ): Promise<unknown> {
        return AccessContext.isRemote(caller) && target === undefined
            ? authorization.concealDenial(error, this.objects)
            : Promise.resolve(error);
    }

    /** Execute, redact and audit one call. */
    async #perform(
        transaction: Transaction,
        authorization: Authorization,
        object: ObjectType,
        name: string,
        input: JsonObject,
        caller: AccessContext,
        options: CallOptions,
    ): Promise<unknown> {
        // build the call on the served type, a creation identified, hiding a refused target the caller cannot see
        const { prepared, writerId, requestId } = options;
        const writes = transaction.changes.writes("every");
        const textWrites =
            object.text.length === 0 ? 0 : transaction.changes.writes([textChunkTable]);
        const earlierText = textWrites === 0 ? undefined : new Set(transaction.changes.changes);
        const shareWrites = transaction.changes.writes([accessRelationship]);
        const earlierShares = shareWrites === 0 ? undefined : new Set(transaction.changes.changes);
        const { context, method, scope, targetId } = await this.#context(
            transaction,
            authorization,
            this.served(object),
            name,
            ObjectStore.#named(transaction, object, name, input, requestId),
            caller,
            options,
        ).catch(async (error: unknown) => {
            throw await this.#conceal(authorization, caller, undefined, error);
        });
        this.instruments.span.current()?.setAttributes({
            "destack.scope": scope,
            ...(targetId === undefined ? {} : { "destack.object.id": targetId }),
        });

        // refuse a target whose spec moved to another generation while its work was prepared
        const preparedGeneration = prepared?.context.target?.["generation"];
        if (
            preparedGeneration !== undefined &&
            context.target?.["generation"] !== preparedGeneration
        ) {
            throw ObjectError.of(
                "GENERATION_CONFLICT",
                `cannot '${name}' ${object.name}: its spec changed while it prepared`,
            );
        }

        // refuse a listing of a scope the caller cannot see, as the scope's absence
        if (method.kind === "list") {
            await authorization.requireSeen(this.objects);
        }

        // open a request's steps at its first call, where undo takes the call back
        const isUndoable =
            options.request !== undefined &&
            options.parentId === undefined &&
            object.isUndoable(name);
        const steps = options.steps ?? (isUndoable ? [] : undefined);
        const inner = steps === undefined ? options : { ...options, steps };

        // run invoked calls in the call's transaction and scope, skipping the clone for built-in reads
        const isDirectRead =
            prepared === undefined &&
            writerId === undefined &&
            (method.kind === "get" || method.kind === "list");
        const called = isDirectRead
            ? context
            : context.with({
                  ...ObjectStore.#preparedFields(prepared),
                  ...(writerId === undefined ? {} : { writerId }),
                  run: this.#invoker(transaction, context, context.execution.callId, inner),
              });

        // authorize the call here unless prepared, or asked at its rows' home for a caller acting alone, which the home authorizes
        let executed: unknown;
        const at = steps?.length;
        const prior =
            steps !== undefined && method.onConflict !== undefined
                ? transaction.changes.copy()
                : undefined;
        const isHomeQuery = this.#isHomeQuery(object, method);
        try {
            if (prepared === undefined && (!isHomeQuery || caller.actors.length > 0)) {
                await method.authorize?.(called);
            }

            // ask a query at its rows' home, else execute it here
            executed = isHomeQuery
                ? await this.#queryHome(object, name, input, scope, caller)
                : await called.attempt(() => method.execute(called));
        }
        // hide a denial the caller cannot see
        catch (error) {
            throw await this.#conceal(authorization, caller, called.target, error);
        }

        // record a mutating call's step at its start
        if (steps !== undefined && at !== undefined && method.mutates) {
            const isRow = method.result === "object" && executed !== undefined;
            const after = isRow ? object.table[TABLE].row(Row.parse(executed)) : undefined;

            // read an upsert's row before, from earlier writes or the transaction
            const id = Method.resultId(executed);
            const key = id === undefined ? undefined : { id };
            const earlier =
                prior === undefined || key === undefined
                    ? undefined
                    : prior.written(object.table, key);
            const original =
                earlier === undefined && prior !== undefined && key !== undefined
                    ? transaction.changes.change(object.table, key)?.before
                    : earlier;
            const before: Row | undefined = context.target ?? original ?? undefined;
            steps.splice(at, 0, StoredStep.of(object, name, input, { before, after }, executed));
        }

        // present the result, track changes and record the call
        const presented = await this.#format(
            context.snapshot,
            authorization,
            object,
            context,
            executed,
        );
        // track the object the call changed: a created one, else its target
        const id = Method.creates(method)
            ? Method.resultId(executed)
            : (targetId ?? Method.resultId(executed));
        if (method.mutates && id !== undefined) {
            const hasTextWrites =
                object.text.length > 0 && transaction.changes.writes([textChunkTable]) > textWrites;
            const textChanges = !hasTextWrites
                ? []
                : earlierText === undefined
                  ? transaction.changes.changes
                  : transaction.changes.changes.filter((change) => !earlierText.has(change));
            await ObjectStore.#change(object, context.with({ id }), transaction.base, textChanges);
            await ObjectStore.#recordRelations(object, context.with({ id }), transaction.base);
        }

        // record the relationships the outermost call wrote on the objects they share
        const isOutermost = options.parentId === undefined;
        if (isOutermost && transaction.changes.writes([accessRelationship]) > shareWrites) {
            const shareChanges = transaction.changes.changes.filter(
                (change) =>
                    change.table === accessRelationship && earlierShares?.has(change) !== true,
            );
            await ObjectStore.#shares(context, transaction.base, shareChanges);
        }
        this.#record(
            transaction,
            object,
            context,
            id,
            presented,
            caller,
            options.request,
            options.component,
            transaction.changes.writes("every") > writes || prepared !== undefined,
            steps,
        );

        return presented;
    }

    /** Run a phase's calls outside its mutation, each a separate request under a derived key. */
    #alone(parent: MethodCall): Run {
        // key each run by the phase's external work and its place among the phase's runs
        const key = present(
            parent.idempotencyKey,
            `the key of ${parent.object.name}.${parent.name}`,
        );
        let runs = 0;

        return async (entry, caller, effect, site) => {
            // place the call in the phase's scope under the next key, then run or read it at its code's site
            const placed = this.#place(entry, parent.scope);
            runs += 1;
            const id = await RequestId.derive(
                parent.now,
                `${key}/${runs}`,
                this.environment.crypto,
            );

            return effect === "read"
                ? this.query(caller, placed, site)
                : (await this.mutate(caller, { id, calls: [placed] }, { site }))[0];
        };
    }

    /** Run a method's calls in its transaction and scope, each authorized for its caller. */
    #invoker(
        transaction: Transaction,
        parent: MethodCall,
        parentId: Identifier<"call">,
        options: CallOptions,
    ): Run {
        // pass the call's options down as the nested calls' parent
        const { writerId, requestId, component, steps, author, times } = options;
        const cascaded: CallOptions = {
            ...(writerId === undefined ? {} : { writerId }),
            ...(requestId === undefined ? {} : { requestId }),
            ...(component === undefined ? {} : { component }),
            parentId,
        };
        const recorded = steps === undefined ? cascaded : { ...cascaded, steps };

        return async (entry, caller, effect, code, manager) => {
            // keep the author and the times in the calls the method makes as its caller
            const isOwn = Caller.key(caller) === Caller.key(parent.caller);
            const authored = {
                ...(author === undefined || !isOwn ? {} : { author }),
                ...(times === undefined || !isOwn ? {} : { times }),
            };

            // refuse an elevated inverse of an undo from a queue
            const isUndoing = parent.method.kind === "undo";
            if (options.isQueued === true && isUndoing && this.isElevated(entry)) {
                throw ObjectStore.#queueError(parent);
            }

            // run the nested call in the method's scope, without undo steps for a cascade
            const result = await this.#runInside(
                transaction,
                this.#place(entry, parent.scope),
                caller,
                effect !== "read",
                code,
                parent,
                effect === "cascade"
                    ? { ...cascaded, ...authored, ...(manager === undefined ? {} : { manager }) }
                    : { ...recorded, ...authored },
            );

            return result;
        };
    }

    /** Record a read that showed guarded personal values revealed, of one object or a scope's. */
    async recordReveal(read: {
        readonly scope: string;
        readonly caller: AccessContext;
        readonly object: ObjectType;
        readonly operation: string;
        readonly id?: string;
        readonly requestId?: string;
    }): Promise<void> {
        const { scope, caller, object, operation, id, requestId } = read;
        await this.audit(scope, caller, {
            package: this.#implementing(object),
            ...(requestId === undefined ? {} : { requestId }),
        }).record(
            undefined,
            objectReveal,
            {
                target: { type: object.name, id: id ?? scope },
                details: { operation },
                outcome: { kind: "success" },
            },
            "access",
        );
    }

    /** Report whether a table is empty in a transaction, cached per commit version. */
    async isTableEmpty(table: Table, transaction: Transaction): Promise<boolean> {
        // reuse the cached empty check while this table's commit version has not advanced
        const name = table[TABLE].sqlName;
        const version = transaction.database.cacheVersions([name])?.[0];
        if (version !== undefined && this.#emptyTables.get(name) === version) {
            return true;
        }
        const row = await transaction.read(table).findFirst({});
        const after =
            version !== undefined ? transaction.database.cacheVersions([name])?.[0] : undefined;
        if (row === undefined && version !== undefined && after === version) {
            this.#emptyTables.set(name, version);
        }

        return row === undefined;
    }

    /** Redact and encode a call's result: a value, an object page, or an object with its texts. */
    async #format(
        view: Snapshot,
        authorization: Authorization,
        object: ObjectType,
        context: MethodCall,
        executed: unknown,
    ): Promise<unknown> {
        const { method, scope } = context;
        const table = object.table;

        // answer a value as is
        if (method.result === "value") {
            return executed;
        }
        // answer a page's objects with the texts it includes
        else if (method.result === "page") {
            const { items, ...page } =
                method.kind === "list" && isListedPage(executed)
                    ? executed
                    : LISTED_PAGE.parse(executed);
            const redacted = await authorization.redact(object, items);
            if (redacted.isRevealing) {
                await this.recordReveal({
                    scope,
                    caller: context.caller,
                    object,
                    operation: context.name,
                    ...(context.requestId === undefined ? {} : { requestId: context.requestId }),
                });
            }

            // read each object as its record, gathering what its relations include
            const included: ListIncluded = { records: {}, relations: {} };
            const objects = zip(redacted.rows, redacted.hidden).map(([row, hidden]) =>
                this.#read(object, row, included, "item", hidden),
            );

            return {
                ...page,
                items: objects,
                ...(Object.keys(included.relations).length === 0 ? {} : { included }),
            };
        }
        // answer one object with its texts, and a read's rollups
        else {
            const read = isPlainRow(executed) ? executed : Row.parse(executed);
            let row: Row;
            let hidden: readonly string[] = [];
            if (Object.keys(object.guards).length === 0 && object.sensitive.length === 0) {
                row = read;
            } else {
                const stored = table[TABLE].row(read);
                const redacted = await authorization.redact(object, [stored]);
                row = nth(redacted.rows, 0);
                hidden = nth(redacted.hidden, 0);
                if (redacted.isRevealing) {
                    await this.recordReveal({
                        scope,
                        caller: context.caller,
                        object,
                        operation: context.name,
                        ...(context.requestId === undefined
                            ? {}
                            : { requestId: context.requestId }),
                        id: requireIdentifier(row["id"]),
                    });
                }
            }
            const id = requireIdentifier(row["id"]);
            // assemble a new object's texts from its chunks, without those hidden from the caller
            const isFreshCreate = method.kind === "create" && method.onConflict === undefined;
            const hasNoTextChunks =
                object.text.length > 0 &&
                authorization.transaction.changes.writes([textChunkTable]) === 0 &&
                (isFreshCreate ||
                    (await this.isTableEmpty(textChunkTable, authorization.transaction)));
            const { changes } = authorization.transaction.changes;
            const texts =
                object.text.length === 0 || hasNoTextChunks
                    ? Chunk.text(object, [], hidden)
                    : isFreshCreate
                      ? Chunk.fromChanges(object, scope, id, changes, hidden)
                      : await Chunk.texts(view, object, scope, id, hidden);
            const formatted = table[TABLE].encodeRecord(row);
            Object.assign(formatted, texts);
            if (method.kind === "get") {
                for (const name of Object.keys(object.rollups)) {
                    formatted[name] = lists.rollupValue(read[name]);
                }
            }

            return formatted;
        }
    }

    /** Read a listed object as its record with its texts, gathering the records it includes. */
    #read(
        object: ObjectType,
        row: Row,
        included: ListIncluded,
        role: "item" | "related",
        hidden: readonly string[],
    ): JsonObject {
        // classify non-column entries into rollups vs chunks and relations in one pass
        const table = object.table[TABLE];
        const id = requireIdentifier(row["id"]);
        let relations: [string, unknown][] | undefined;
        let rolled: Record<string, JsonValue> | undefined;
        for (const name in row) {
            if (!Object.hasOwn(row, name) || Object.hasOwn(table.columns, name)) {
                continue;
            }
            if (Object.hasOwn(object.rollups, name)) {
                rolled ??= {};
                rolled[name] = lists.rollupValue(row[name]);
            } else {
                relations ??= [];
                relations.push([name, row[name]]);
            }
        }

        // encode rows with only own columns and rollups directly
        if (relations === undefined) {
            const record = table.encodeRecord(row);
            const formatted = rolled === undefined ? record : Object.assign(record, rolled);
            if (role === "related") {
                included.records[id] = formatted;
            }

            return formatted;
        }

        // read its texts and each relation's identifiers, a reference to several types under the reference
        const texts: Record<string, JsonValue> = {};
        const related: Record<string, null | string | readonly string[]> = {};
        for (const [name, value] of relations) {
            // read the texts its chunks hold
            if (name === CHUNKS) {
                Object.assign(texts, Chunk.text(object, Chunk.included(value), hidden));
            }
            // gather each related record once, by its identifier
            else {
                const target = this.relations.related(object, name).object;
                const gather = (each: unknown) =>
                    requireIdentifier(
                        this.#read(
                            target,
                            isPlainRow(each) ? each : Row.parse(each),
                            included,
                            "related",
                            [],
                        )["id"],
                    );
                const ids =
                    value === null || value === undefined
                        ? null
                        : Array.isArray(value)
                          ? value.map((each) => gather(each))
                          : gather(value);
                const reference = RelationName.reference(name);
                related[reference] = ids ?? related[reference] ?? null;
            }
        }

        // read the object's own columns as its record, keeping a related record once
        const record = Object.assign(table.encodeRecord(row), texts, rolled);
        if (role === "related") {
            included.records[id] = record;
        }
        if (Object.keys(related).length > 0) {
            included.relations[id] = related;
        }

        return record;
    }

    /** Update an object for a call's writes beside its row, then record its history. */
    static async #change(
        object: ObjectType,
        context: MethodCall,
        from: LogPosition,
        texts: readonly RowChange[],
    ): Promise<void> {
        // skip objects without history or texts
        const history = object.declared.tracked;
        if (history === undefined && object.text.length === 0) {
            return;
        }

        // take the object's row written in this transaction, else read it after a write of its texts alone
        const id = present(context.id, "the changed object");
        const written = context.transaction.changes.change(object.table, { id });
        const after =
            written === undefined
                ? context.target !== undefined &&
                  context.transaction.changes.writes([object.table]) === 0
                    ? context.target
                    : await context.transaction.read(object.table).findFirst({ where: { id } })
                : written.after === null
                  ? undefined
                  : object.table[TABLE].record(written.after);

        // record the removal of an object whose history outlives it
        const reference = object.reference(context.scope, id);
        if (after === undefined) {
            if (history?.isPermanent === true && context.target !== undefined) {
                const removal = { object, parent: reference, before: context.target, from };
                await TrackedHistory.remove(history, context, removal);
            }

            return;
        }

        // read the row before the call
        const target = context.target?.["id"] === id ? context.target : undefined;
        const before: Row | undefined =
            target ??
            (written === undefined
                ? after
                : written.before === null
                  ? undefined
                  : object.table[TABLE].record(written.before));

        // list the fields the call changed: its row's and its texts'
        const fields =
            texts.length === 0
                ? object.changed(before, after)
                : [
                      ...new Set([
                          ...object.changed(before, after),
                          ...Chunk.fields(reference, texts),
                      ]),
                  ];

        // advance the object's revision when the call wrote its texts alone
        const isRowWritten =
            before === undefined ||
            RowRevision.parse(before).revision !== RowRevision.parse(after).revision;
        if (!isRowWritten && fields.length > 0) {
            const revised = Row.parse({ ...after, ...context.at(after).revised({}) });
            await context.write({
                table: object.table,
                before: after,
                after: revised,
            });
        }

        // record the change in the object's history
        if (history !== undefined) {
            await TrackedHistory.record(history, context, {
                object,
                parent: reference,
                before,
                after,
                changed: fields,
                relations: ObjectStore.#writtenRelations(object, context, id),
                from,
            });
        }
    }

    /** Record each relationship change in the history of the object it shares, where kept. */
    static async #shares(
        context: MethodCall,
        from: LogPosition,
        changes: readonly RowChange[],
    ): Promise<void> {
        for (const change of changes) {
            // find the shared object's type, where the store keeps its history
            const row = present(change.after ?? change.before, "a relationship change");
            const { object } = Relationship.decode(Table.record(accessRelationship, row));
            const key = ObjectTypeReference.key(object);
            const type = context.execution.store.objects.find(
                (served) => ObjectTypeReference.key(served.typeReference) === key,
            );

            // skip a type without history
            if (type?.declared.tracked === undefined) {
                continue;
            }

            // move the share to the person who claims it
            const [before, after] = [change.before, change.after].map((side) =>
                side === null
                    ? undefined
                    : Relationship.decode(Table.record(accessRelationship, side)),
            );
            if (
                before !== undefined &&
                after !== undefined &&
                !Subject.same(before.subject, after.subject)
            ) {
                await TrackedHistory.claim(context, after, before.subject);
            }
            // record its role change
            else {
                for (const share of await ObjectStore.#share(context, object, change)) {
                    await TrackedHistory.share(context, object, type, share, from);
                }
            }
        }
    }

    /** Read a relationship change as a share. */
    static async #share(
        context: MethodCall,
        reference: ObjectReference,
        change: RowChange,
    ): Promise<RevisionShare[]> {
        // read each side's share role on this object
        const role = (row: Row | null) => {
            // skip a missing side
            if (row === null) {
                return undefined;
            }
            const relationship = Relationship.decode(Table.record(accessRelationship, row));
            const isOwn =
                ObjectReference.key(relationship.object) === ObjectReference.key(reference);

            return !("role" in relationship) || !isOwn
                ? undefined
                : { subject: relationship.subject, role: relationship.role };
        };
        const before = role(change.before);
        const after = role(change.after);

        // skip a change without a role
        const subject = (after ?? before)?.subject;
        if (subject === undefined || before?.role === after?.role) {
            return [];
        }

        // record each role with its name
        const named = async (side: typeof before) =>
            side === undefined ? null : await ObjectStore.#shareRole(context, side.role);

        return [{ subject, before: await named(before), after: await named(after) }];
    }

    /** Read the name of a role a share gives, also of one the transaction removed. */
    static async #shareRole(context: MethodCall, id: string): Promise<ShareRole> {
        // read a predefined role
        const predefined = Role.predefined(id);
        if (predefined !== undefined) {
            return { id: predefined.id, name: predefined.name };
        }

        // read a role of the scope, else the row the transaction removed
        const { transaction } = context;
        const role = await transaction
            .read(accessRole)
            .findFirst({ where: { id: schema.identifier("role").parse(id) } });
        const removed = transaction.changes.changes.find(
            ({ table, before }) => table === accessRole && before?.["id"] === id,
        )?.before;
        const row = role ?? Table.record(accessRole, present(removed, `the role '${id}'`));

        return { id: row.id, name: row.name };
    }

    /** List an object's history relations whose rows the call's transaction wrote. */
    static #writtenRelations(object: ObjectType, context: MethodCall, id: string): string[] {
        const { changes } = context.transaction.changes;

        return context.execution.store.relations
            .history(object)
            .filter((relation) =>
                changes.some(
                    (change) =>
                        change.table === relation.type.table &&
                        [change.before, change.after].some((row) => row?.[relation.column] === id),
                ),
            )
            .map(({ name }) => name);
    }

    /** Record a change of an object in the history of each owner it belongs to. */
    static async #recordRelations(object: ObjectType, context: MethodCall, from: LogPosition) {
        // skip a type outside every history, or a call leaving its row as it was
        const owners = context.execution.store.relations.owners(object);
        const id = present(context.id, "the changed object");
        const written = context.transaction.changes.change(object.table, { id });
        if (owners.length === 0 || written === undefined) {
            return;
        }

        // list the owners the object had before the change and has after it
        const named = owners.flatMap((each) => {
            const ids = [written.before, written.after].map((row) => row?.[each.column]);

            return [...new Set(ids)].map((ownerId) => ({ ...each, ownerId }));
        });
        for (const { owner, name, ownerId } of named) {
            const options = present(owner.declared.tracked, `the history of ${owner.name}`);
            const found =
                typeof ownerId === "string"
                    ? await context.transaction
                          .read(owner.table)
                          .findFirst({ where: { id: ownerId } })
                    : undefined;

            // record the changed relation on an owner that still exists
            if (typeof ownerId === "string" && found !== undefined) {
                await TrackedHistory.record(options, context, {
                    object: owner,
                    parent: owner.reference(context.scope, ownerId),
                    before: found,
                    after: found,
                    changed: [],
                    relations: [name],
                    from,
                });
                await ObjectStore.#stamp(owner, context, found);
            }
        }
    }

    /** Stamp an owner edited through its related objects, once a minute for each person. */
    static async #stamp(owner: ObjectType, context: MethodCall, before: Row): Promise<void> {
        // leave an owner whose table records no edits, or which has a recent or later one
        const stamped = RowStamp.safeParse(before).data;
        const author = present(context.author, "the author of a tracked change");
        const isAuthored = stamped?.updatedById !== undefined;
        const { updatedAt } = context.times;
        const isRecent =
            stamped !== undefined &&
            stamped.updatedAt > updatedAt - STAMP_MILLISECONDS &&
            (!isAuthored ||
                stamped.updatedById === author.id ||
                context.isBefore(stamped.updatedAt));
        if (stamped === undefined || isRecent) {
            return;
        }

        // stamp the next revision, the time and the author
        const after = Row.parse({
            ...before,
            revision: RowRevision.parse(before).revision + 1,
            updatedAt,
            ...(isAuthored ? { updatedBy: Subject.object(author) } : {}),
        });
        await context.write({ table: owner.table, before, after });
    }

    /** Record a principal's call: audit durable changes, and journal requests for retries. */
    #record(
        transaction: Transaction,
        object: ObjectType,
        context: MethodCall,
        id: string | undefined,
        presented: unknown,
        caller: AccessContext,
        request: CallRequest | undefined,
        component: string | undefined,
        isEffective: boolean,
        undoable: readonly StoredStep[] | undefined,
    ): void {
        // record only a principal's calls, a nested call taking effect within its parent
        if (context.execution.parentId !== undefined) {
            return;
        }

        // audit durable changes and record client requests
        const { method, scope, name } = context;
        const isAudited =
            method.mutates &&
            method.isAudited !== false &&
            object.storage === "durable" &&
            (component === undefined || isEffective);
        const journaled = component === undefined ? request : undefined;
        const target = id === undefined ? { type: "scope", id: scope } : { type: object.name, id };
        const recorded: {
            target: typeof target;
            details: {};
            outcome: sync.Outcome;
            id: Identifier<"call">;
        } = {
            id: context.execution.callId,
            target,
            details: {},
            outcome: {
                kind: "success",
                ...(request === undefined ? {} : { value: schema.json().parse(presented ?? null) }),
            },
        };

        // add the call to the transaction's batch of recorded calls
        if (!isAudited && journaled === undefined) {
            return;
        }
        const recorder = this.audit(scope, caller, {
            package: this.#implementing(object),
            ...(component === undefined ? {} : { component }),
            ...(context.requestId === undefined ? {} : { requestId: context.requestId }),
        });
        const isSecret =
            object.isSecret(name, "result") ||
            undoable?.some((step) =>
                context.requireType(step.object).isSecret(step.name, "step"),
            ) === true;
        const steps = undoable ?? (method.mutates ? [StoredStep.call(object, name, id)] : []);
        transaction.batch(this.#calls, () => {
            const record = recorder.ended(
                object.audit(name),
                recorded,
                "activity",
                isAudited,
                journaled,
            );

            return { ...record, recording: { ...record.recording, steps, isSecret } };
        });
    }

    /** Give a prepared creation without an identifier its own, for its prepared work. */
    static async #identified(
        call: Expansion,
        scope: string,
        environment: Environment,
    ): Promise<Expansion> {
        const method = call.object.method(call.name);
        const isUnnamed =
            method.kind === "create" &&
            method.prepare !== undefined &&
            call.input["id"] === undefined;

        return isUnnamed
            ? {
                  ...call,
                  input: {
                      ...call.input,
                      id: await call.object.assignId(call.input, scope, environment),
                  },
              }
            : call;
    }

    /** Identify an unnamed creation of an underived type at the transaction's next position. */
    static #named(
        transaction: Transaction,
        object: ObjectType,
        name: string,
        input: JsonObject,
        requestId: string | undefined,
    ): JsonObject {
        const isUnnamed =
            object.method(name).kind === "create" &&
            object.declared.identify === undefined &&
            input["id"] === undefined &&
            requestId !== undefined &&
            !transaction.isReading;

        return isUnnamed
            ? {
                  ...input,
                  id: Identifier.derive(object.identity, requestId, transaction.takePosition()),
              }
            : input;
    }

    /** Project a read's result onto the audit details its method declares. */
    static #detailsOf(
        details: schema.Object<Record<string, schema.Schema>>,
    ): (value: unknown) => Readonly<Record<string, unknown>> {
        return (value) => {
            const result = details.loose().parse(value);

            return Object.fromEntries(
                Object.keys(details.shape).map((field) => [field, result[field]]),
            );
        };
    }

    /** Build the fields a call takes from its prepared work: the value and the idempotency key. */
    static #preparedFields(
        work: Prepared,
    ): Partial<Pick<MethodCall, "prepared" | "idempotencyKey">> {
        if (work === undefined) {
            return {};
        }
        const key = work.context.idempotencyKey;

        return { prepared: work.value, ...(key === undefined ? {} : { idempotencyKey: key }) };
    }

    /** List the settlements of prepared work, in call order. */
    static #settlementsOf(prepared: readonly Prepared[]): (string | undefined)[] {
        return prepared.map((work) => work?.settlement);
    }

    /** Serve a served package: its routes, mounts, controllers, access and headers. */
    #packageHandler(
        entry: Catalog["served"][number],
    ): PackageHandler & { readonly objects: ObjectStore } {
        // implement the package's types
        const { mounts = {}, access, responseHeaders } = entry.definition;
        const implemented = this.implement(entry.package, entry.objects);

        // answer the package's mounts below its path
        const mounted = ObjectStore.#mountFetch(entry.package, mounts, this);

        // answer the files of the package's objects before its mounts
        const files = new ObjectFileServer({
            blobs: this.blobs,
            database: this.database,
            environment: this.environment,
            key: () => this.fileKey(),
            types: entry.objects,
            read: (type, name, input, context) => this.#answer(type, name, input, context),
            require: async (type, permission, { scope, id }, context) => {
                const authorization = await this.authorize(
                    Transaction.reading(this.database),
                    scope,
                    context.access(scope),
                );
                await authorization.require(
                    type.policy.permission(permission),
                    type.reference(scope, id),
                );
            },
        });
        const fetch: PackageHandler["fetch"] = async (request, context) =>
            (await files.fetch(request, context)) ?? (await mounted?.(request, context));

        // route each protocol it implements
        const protocols = new Map(
            entry.package.protocols.map((protocol) => [
                protocol.id,
                ObjectStore.#protocolRoutes(protocol, entry),
            ]),
        );

        return {
            ...implemented,
            ...(access === undefined ? {} : { access }),
            ...(responseHeaders === undefined ? {} : { responseHeaders }),
            fetch,
            protocols,
        };
    }

    /** List the routes of a protocol a package implements, refusing a type or mount it skips. */
    static #protocolRoutes(
        protocol: Package,
        entry: Catalog["served"][number],
    ): ReadonlySet<string> {
        // require each of the protocol's types handled and each of its mounts answered
        const types: readonly ObjectType[] = Object.values(protocol.objects).filter(
            (type) => type instanceof ObjectType,
        );
        const unhandled = types.find((type) => !entry.objects.some((each) => each.same(type)));
        const mounts: readonly MountDeclaration[] = Object.values(protocol.mounts);
        const unanswered = mounts.find(
            (mount) => entry.definition.mounts?.[mount.name] === undefined,
        );
        if (unhandled !== undefined) {
            throw new TypeError(
                `'${entry.package.name}' implements '${protocol.name}' without handling '${unhandled.name}'`,
            );
        } else if (unanswered !== undefined) {
            throw new TypeError(
                `'${entry.package.name}' implements '${protocol.name}' without answering mount '${unanswered.name}'`,
            );
        }

        // route its types' collections, its mounts' paths and the store's connection
        return new Set([
            ...types.map((type) => `${type.route.prefix}/${Casing.kebab(type.plural)}`),
            ...mounts.map((mount) => mount.path),
            ObjectStorePath.connect,
            ObjectStorePath.push,
            ObjectStorePath.file,
        ]);
    }

    /** Route requests below a package's path to the mounts answering their paths. */
    static #mountFetch(
        handle: Package,
        answers: Readonly<Record<string, MountFetch>>,
        store: ObjectStore,
    ): PackageHandler["fetch"] {
        // pair each declared mount with its answer, refusing an answer of none declared
        const mounts = Object.values(handle.mounts).map((mount) => {
            const fetch = answers[mount.name];
            if (fetch === undefined) {
                throw new TypeError(
                    `package '${handle.name}' does not implement mount '${mount.name}'`,
                );
            }

            return { name: mount.name, path: mount.path, callers: mount.callers, fetch };
        });
        const stray = Object.keys(answers).find((name) => handle.mounts[name] === undefined);
        if (stray !== undefined) {
            throw new TypeError(`package '${handle.name}' does not declare mount '${stray}'`);
        } else if (mounts.length === 0) {
            return undefined;
        }

        return async (request, context) => {
            // find the mount whose path the request is at or below
            const url = new URL(request.url);
            const mount = mounts.find(
                ({ path }) => url.pathname === path || url.pathname.startsWith(`${path}/`),
            );
            if (mount === undefined) {
                return undefined;
            }

            // allow the installation itself or identified callers of the declared types, leaving a mount declaring none its protocol
            const { callers } = mount;
            const caller =
                callers === undefined
                    ? AccessContext.of(Caller.anonymous(), context.clock.now())
                    : context.access();
            const isDeclared =
                callers === undefined ||
                (callers === "self"
                    ? Subject.same(caller.subject, store.principal)
                    : callers.some(
                          (type) =>
                              type.packageId === caller.subject.packageId &&
                              type.type === caller.subject.type,
                      ));
            if (callers !== undefined && Caller.isAnonymous(caller)) {
                throw ObjectError.of(
                    "CREDENTIAL_UNAUTHENTICATED",
                    "authentication required: caller credential is missing",
                );
            } else if (!isDeclared) {
                throw ObjectError.of(
                    "MOUNT_REFUSES_CALLER_DENIED",
                    `caller ${caller.subject.type} '${caller.subject.id}' is forbidden: rejected by mount '${mount.name}'`,
                );
            }

            // answer below the mount's path, trusting a client's head from a machine's route or the installation alone
            url.pathname = url.pathname.slice(mount.path.length) || "/";
            const headers = new Headers(request.headers);
            if (!request.headers.has(ROUTE_HEADER) && callers !== "self") {
                headers.delete(CLIENT_HEAD_HEADER);
            }

            return mount.fetch(copyRequest(request, { headers }, url.href), caller, context, store);
        };
    }

    /** List the subscriptions of the declared and the followed shapes, one per replica. */
    async #shapeSubscriptions(options: {
        readonly target: string;
        readonly view: Snapshot;
        readonly live: readonly Shape[];
        readonly changes?: readonly Change[];
    }): Promise<SubscriberEntry[]> {
        // read the shapes: fixed, per row of the store's own types, and followed
        const read = await Promise.all(
            this.#catalog.shapes.map(async (shape) =>
                "from" in shape
                    ? await this.#readShapes(shape, options.view, options.changes)
                    : [shape],
            ),
        );

        // group the queries by replica: publication, scope and principal, the store's own as none
        const groups = new Map<string, Map<string, Shape>>();
        for (const shape of [...read.flat(), ...options.live]) {
            const subject = this.#follower(shape.subject);
            for (const query of shape.queries) {
                const type = Shape.typeOf(query, this.#types);
                const replica = Shape.replicaName(type.publication, subject);
                const key = sync.ReplicaSet.owner(replica, shape.scope);
                const group = groups.get(key) ?? new Map<string, Shape>();
                group.set(canonicalize(query), {
                    scope: shape.scope,
                    queries: [query],
                    ...(subject === undefined ? {} : { subject }),
                });
                groups.set(key, group);
            }
        }

        // subscribe to each group toward its scope's home, as one replica
        return [...groups.values()].map((group) => {
            const subscription = Shape.subscription([...group.values()], this.#types, {
                target: options.target,
                writerId: this.writerId,
            });

            return { subscription, home: subscription.scope };
        });
    }

    /** Read the active follower rows that have not lapsed. */
    #liveFollowers(view: Snapshot): Promise<Select<typeof shapeFollower>[]> {
        return view.read(shapeFollower).findMany({
            where: {
                OR: [{ expiresAt: { isNull: true } }, { expiresAt: { gt: this.clock.now() } }],
            },
        });
    }

    /** Deduplicate active follower rows into distinct followed shapes, reusing unchanged parses. */
    #liveShapes(rows: readonly Select<typeof shapeFollower>[]): Shape[] {
        // reuse parsed shapes whose stored key is unchanged and drop expired ones
        const next = new Map<string, Shape>();
        for (const row of rows) {
            const key = `${row.scope}\0${row.queries}\0${row.subject}`;
            if (!next.has(key)) {
                next.set(key, this.#followedShapes.get(key) ?? ObjectStore.#shapeOf(row));
            }
        }
        this.#followedShapes = next;

        return [...next.values()];
    }

    /** Read the principal a shape is read as, none for the store's own. */
    #follower(subject: Subject | undefined): Subject | undefined {
        return subject === undefined || Subject.key(subject) === Subject.key(this.principal)
            ? undefined
            : subject;
    }

    /** Read a row shape's shapes over the store's rows, again only for rows a change touched. */
    async #readShapes(
        rowShape: RowShape,
        view: Snapshot,
        changes: readonly Change[] | undefined,
    ): Promise<Shape[]> {
        // reuse the parameters while what they read stays unchanged, else read them again
        const previous = this.#rowListings.get(rowShape);
        const isReused =
            changes !== undefined &&
            previous !== undefined &&
            !changes.some((change) => previous.reads.touches(change));
        if (
            isReused &&
            !changes.some(
                (change) =>
                    previous.scan.touches(change) ||
                    [...previous.rows.values()].some((entry) => entry.reads.touches(change)),
            )
        ) {
            view.reads?.add(previous.reads);
            view.reads?.add(previous.scan);
            for (const entry of previous.rows.values()) {
                view.reads?.add(entry.reads);
            }

            return [...previous.rows.values()].flatMap((entry) =>
                entry.shape === undefined ? [] : [entry.shape],
            );
        }
        const read = isReused ? previous : await this.#bind(rowShape, view);
        view.reads?.add(read.reads);

        // read the rows of the store's database the keys come from, in identifier order
        const table = rowShape.from.table;
        const scan = new ReadSet();
        const rows = await view
            .recording(scan)
            .read(table)
            .findMany({ where: read.binding.where ?? {}, orderBy: { id: "asc" } });
        view.reads?.add(scan);

        // list the source rows the commit changed, whose keys read again
        const changed = new Set(
            (changes ?? [])
                .filter((change) => Change.of(change, table))
                .map((change) => Key.name(table, change.key)),
        );

        // reuse a row's key while the parameters, the row and what its key read stay unchanged, else read it again
        const listed = new Map<string, RowEntry>();
        const keys = await Promise.all(
            rows.map(async (row) => {
                // reuse the key while the parameters, the row and what its key read stay unchanged
                const name = Key.name(table, row);
                const known = isReused ? previous.rows.get(name) : undefined;
                const isKept =
                    changes !== undefined &&
                    known !== undefined &&
                    !changed.has(name) &&
                    !changes.some((change) => known.reads.touches(change));
                const entry = isKept ? known : await this.#readShape(read.binding, row, view);

                // list the row's entry, and its reads in the listing's
                listed.set(name, entry);
                view.reads?.add(entry.reads);

                return entry.shape === undefined ? [] : [entry.shape];
            }),
        );
        this.#rowListings.set(rowShape, { ...read, scan, rows: listed });

        return keys.flat();
    }

    /** Bind a row shape to one listing's parameters, recording what they read. */
    async #bind(
        rowShape: RowShape,
        view: Snapshot,
    ): Promise<Pick<RowListing, "binding" | "reads">> {
        const reads = new ReadSet();
        const binding = await rowShape.bind(view.recording(reads), this.space);

        return { binding, reads };
    }

    /** Read the shape one source row follows, recording what it read. */
    async #readShape(
        binding: RowBinding,
        row: Parameters<RowBinding["shape"]>[0],
        view: Snapshot,
    ): Promise<RowEntry> {
        const reads = new ReadSet();
        const shape = await binding.shape(row, view.recording(reads));

        return { shape, reads };
    }
}

/** The start of a catalog's compile on both clocks. */
interface CompileStart {
    /** The world's time it started at, in milliseconds. */
    readonly world: number;
    /** The host's monotonic time it started at, in milliseconds. */
    readonly host: number;
}

/** A view a served installation's build compiles. */
interface StoreView {
    /** The installation's name. */
    readonly installation: string;
    /** The view's name. */
    readonly view: string;
    /** The view as its build describes it. */
    readonly description: ViewDescription;
}

/** Report whether a value is an async iterable. */
function isAsyncIterable(value: unknown): value is AsyncIterable<unknown> {
    return typeof value === "object" && value !== null && Symbol.asyncIterator in value;
}

/** Report whether a built-in list result already carries an item array. */
function isListedPage(
    value: unknown,
): value is { readonly items: Row[]; readonly [key: string]: unknown } {
    return (
        typeof value === "object" &&
        value !== null &&
        "items" in value &&
        Array.isArray(value.items)
    );
}

/** Report whether a value is a plain object row without running Zod parsing. */
function isPlainRow(value: unknown): value is Row {
    return typeof value === "object" && value !== null && !Array.isArray(value);
}

/** Require a non-empty string row identifier without running Zod parsing. */
function requireIdentifier(value: unknown): string {
    if (typeof value === "string" && value.length > 0) {
        return value;
    }

    return IDENTIFIER.parse(value);
}

/** A prediction's target the replica lacks. */
class AbsentTarget extends Error {
    /** Describe the target by its type and identifier. */
    constructor(type: string, id: string) {
        super(`${type} '${id}' is not in the replica`);
    }
}
