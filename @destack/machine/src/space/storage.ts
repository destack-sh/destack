import { type Package, tablesOf, call, ObjectDescription, type ObjectType } from "@destack/object";
import type { SpaceProvider, StoreProvider } from "@destack/installation/object";
import type { SocketRegistry } from "./socket.ts";
import { MAIN_DATABASE } from "@destack/installation/declare";
import { claim, organization } from "@destack/account/object";
import { Entitlement } from "@destack/finance/object";
import { identityKey } from "@destack/account/identity";
import { KNOWN_TYPES, spaceReplicated, spaceTables } from "@destack/installation/stack";
import { packageObject } from "@destack/registry/object";
import type { CatalogueBucketHost } from "@destack/bucket/provider";
import type { S3Credentials } from "@destack/bucket/s3";
import {
    DatabaseState,
    defineDatabase,
    ENGINE,
    replicatedState,
    Table,
    TABLE,
    type TableState,
} from "@destack/db";
import type { Environment } from "@destack/environment";
import installationPackage from "@destack/installation/package";
import objectPackage from "@destack/object/package";
import { PackageId } from "@destack/package";
import settingPackage from "@destack/setting/package";
import workflowPackage from "@destack/workflow/package";
import type { BlobStore, DatabaseConnection } from "@destack/db/database";
import type { EventKind } from "@destack/event";
import type { EventStore } from "@destack/event/store";
import type { Connector } from "@destack/resource";
import { canonicalize, Digest, type Identifier, schema, Version } from "@destack/schema";
import type { BuildStore } from "@destack/build/store";
import type { ExternalStorage } from "@destack/object/server";
import type { Traffic } from "../gateway/traffic.ts";
import type { Measurement } from "../meter/index.ts";

/** The object types of the engine's packages. */
export const ENGINE_TYPES: readonly ObjectType[] = [
    ...KNOWN_TYPES,
    ...Object.values(installationPackage.objects),
    ...Object.values(objectPackage.objects),
    ...Object.values(settingPackage.objects),
    ...Object.values(workflowPackage.objects),
];

/** The tables the kernel reads replicated in every space. */
const KERNEL_REPLICATED: readonly Table[] = [
    ...spaceReplicated,
    organization.table,
    ...Entitlement.objects.map((type) => type.table),
    packageObject.table,
    claim.table,
];

/** The types a release stores in its space's main database. */
export const ReleaseTypes = schema.object({
    /** The package storing its types. */
    packageId: PackageId,
    /** The protocols the package implements. */
    protocols: schema.array(PackageId),
    /** The package's types and the types of other apps they refer to. */
    types: schema.array(ObjectDescription),
});
/** The types a release stores in its space's main database. */
export type ReleaseTypes = schema.Infer<typeof ReleaseTypes>;

/** The storage of a machine's spaces, opened as one volume per space. */
export interface SpaceStorage {
    /** The main database every space stores: stack tables, hosted records and events. */
    readonly main: ReturnType<typeof defineDatabase>;
    /** The tables every space replicates of installable packages, declared by its deploys. */
    readonly replicated: readonly Table[];
    /** The event kinds every space records: its calls and its servers' event types. */
    readonly kinds: readonly EventKind[];
    /** The servers' ephemeral object types, which a space stores in memory with its sockets. */
    readonly ephemeral: readonly ObjectType[];
    /** List the spaces whose storage the host stores. */
    readonly list: () => Promise<readonly Identifier<"space">[]>;
    /** Report whether a space is stored here: any on a computer, the object's one on Workers. */
    readonly isLocal: (space: Identifier<"space">) => boolean;
    /**
     * Open a space's volume with its database migrated to the engine's tables, until it closes.
     *
     * A replicated table that a release applied changes with the release, when the space starts.
     */
    readonly open: (space: Identifier<"space">) => Promise<SpaceVolume>;
    /** Delete a closed space's volume. */
    readonly delete: (space: Identifier<"space">) => Promise<void>;
}

/** One space's volume while it runs: its database, blobs, events, buckets, sockets and graphs. */
export interface SpaceVolume {
    /** The space's database. */
    readonly database: DatabaseConnection;
    /** The space's blobs, which its rows' blob columns and its event segments keep alive. */
    readonly blobs: BlobStore;
    /** The space's events: its calls, telemetry and analytics, their segments in its blobs. */
    readonly events: EventStore;
    /** The registry of the space's live sockets and presence. */
    readonly sockets: SocketRegistry;
    /** The providers of the resources the space's installations bind, such as databases. */
    readonly providers: readonly (SpaceProvider | StoreProvider)[];
    /** The connectors of the host's backends the space's installations bind, such as Git. */
    readonly connectors: readonly Connector[];
    /** Open the space's buckets once, serving them over S3 to the space's credentials. */
    readonly buckets: (
        credentials: (scope: string) => Promise<S3Credentials | undefined>,
    ) => CatalogueBucketHost;
    /** Open the graphs of the space's builds once, as external objects. */
    readonly graphs: (
        builds: Pick<
            BuildStore,
            "storeOf" | "contains" | "contents" | "image" | "attachment" | "graph" | "file"
        >,
    ) => ExternalStorage;
    /** Read what the space used over an interval, with the traffic its gateway counted. */
    readonly measure: (
        buckets: Pick<CatalogueBucketHost, "bytes">,
        from: number,
        to: number,
        traffic: Traffic,
    ) => Promise<Measurement[]>;
    /** Close what the host opened for the space once it stops. */
    readonly close: () => Promise<void>;
}

/** The storage of a machine's spaces: the kernel's, each installation adding its own. */
export const SpaceStorage = {
    /** Declare what every space stores before its installations: the kernel's tables and events. */
    declare(): Pick<SpaceStorage, "main" | "replicated" | "kinds" | "ephemeral"> {
        return {
            main: SpaceStorage.main(),
            replicated: SpaceStorage.replicas(),
            kinds: [call.eventKind()],
            ephemeral: [],
        };
    },

    /** Declare a space's main database before its installations: kernel tables and replicas. */
    main(
        additions: {
            /** The packages the space serves, owning their tables and their protocols'. */
            readonly packages?: readonly Pick<Package, "objects" | "tables" | "protocols">[];
            /** The types the space follows beside the stack's. */
            readonly follows?: readonly ObjectType[];
            /** The space's own further tables. */
            readonly tables?: readonly Table[];
        } = {},
    ): ReturnType<typeof defineDatabase> {
        // replicate the rows the kernel reads, beside the space's own rows of their types
        const derived = spaceTables(additions);
        const replicated = new Set<Table>(KERNEL_REPLICATED);

        // own the tables of the packages the space serves and of the protocols they implement
        const served = (additions.packages ?? []).flatMap((each) => [each, ...each.protocols]);
        const owned = new Set(tablesOf({ packages: served, follows: [], tables: [] }).tables);
        const installed = new Set(SpaceStorage.replicas(additions));

        // store the stack's and the additions' other tables, the space's identity keys and the calls
        const tables = [...derived.tables, ...owned, identityKey, ...call.tables].filter(
            (table) => !replicated.has(table) && (owned.has(table) || !installed.has(table)),
        );

        return defineDatabase({
            name: MAIN_DATABASE,
            tables: [...new Set(tables)],
            replicated: [...replicated],
        });
    },

    /** List the tables a space replicates of installable packages, declared by its deploys. */
    replicas(
        additions: {
            /** The types the space follows beside the stack's. */
            readonly follows?: readonly ObjectType[];
        } = {},
    ): readonly Table[] {
        // leave the tables the kernel replicates itself to the storage
        const derived = spaceTables({ follows: additions.follows ?? [] });
        const kernel = new Set<Table>(KERNEL_REPLICATED);
        const replicated = derived.replicated ?? [];

        return [...new Set(replicated)].filter((table) => !kernel.has(table));
    },
    /** Describe the tables a release requires. */
    describe(
        storage: Pick<SpaceStorage, "main" | "replicated">,
        { packageId, protocols, types }: ReleaseTypes,
    ): DatabaseState {
        // describe the package's own tables
        const { tables } = ObjectDescription.tables(types, [packageId], ENGINE_TYPES);

        // describe the tables of the protocols it implements
        const implemented = Table.affected(
            ENGINE_TYPES.filter((type) => protocols.includes(type.package.id))
                .filter((type) => type.storage === "durable" || type.storage === "events")
                .flatMap((type) => type.tables),
        );
        const described = DatabaseState.of([...implemented], { packages: protocols }).tables;

        // list both with the replicated ones as replicas
        const replicated = new Set([
            ...storage.replicated.map((table) => table[TABLE].sqlName),
            ...storage.main.replicated,
        ]);
        const isReplicated = (each: TableState) => replicated.has(each.table.name);
        const list = (dialect: "sqlite" | "postgresql") =>
            [...tables[dialect], ...described[dialect].filter(isReplicated)].map((each) =>
                isReplicated(each) ? replicatedState(each, dialect) : each,
            );

        return { tables: { sqlite: list("sqlite"), postgresql: list("postgresql") } };
    },

    /** List the replicas and the tables of a main database's states. */
    tables(
        { replicated }: Pick<SpaceStorage, "replicated">,
        states: readonly DatabaseState[],
        { dialect }: Pick<DatabaseConnection, "dialect">,
    ): (readonly TableState[])[] {
        const names = new Set(replicated.map((table) => table[TABLE].sqlName));
        const replicas = DatabaseState.of(replicated, { replicated: names });

        return [replicas, ...states].map((state) => state.tables[dialect]);
    },

    /** Digest a release's build and states, or the tables a checkout declares, as their stamp. */
    async stamp(
        states: readonly Digest[],
        declare: () => Promise<readonly (readonly TableState[])[]>,
        { build, crypto }: Pick<Environment, "build" | "crypto">,
    ): Promise<Digest> {
        const isBuilt = build !== null && Version.isRelease(ENGINE);
        const stamped = isBuilt ? { build, states } : { declared: await declare() };

        return Digest.of(canonicalize(stamped), crypto);
    },
};
