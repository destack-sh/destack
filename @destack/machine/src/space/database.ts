import { Database } from "bun:sqlite";
import {
    type DatabaseKind,
    DatabaseState,
    defineDatabase,
    defineTable,
    ENGINE,
    eq,
    integer,
    replicatedState,
    Table,
    TABLE,
    text,
    type TableState,
} from "@destack/db";
import {
    type DatabaseConnection,
    DatabaseHandle,
    type DatabaseHost,
    type DatabasePlan,
} from "@destack/db/database";
import type { Environment } from "@destack/environment";
import type { EventKind } from "@destack/event";
import { claim, organization } from "@destack/account/object";
import { identityKey } from "@destack/account/identity";
import { Entitlement } from "@destack/finance/object";
import { MAIN_DATABASE } from "@destack/installation/declare";
import { SPACE_PROVIDER } from "@destack/installation/object";
import installationPackage from "@destack/installation/package";
import { KNOWN_TYPES, spaceReplicated, spaceTables } from "@destack/installation/stack";
import { call, ObjectDescription, type ObjectType, type Package, tablesOf } from "@destack/object";
import objectPackage from "@destack/object/package";
import { PackageId } from "@destack/package";
import { packageObject } from "@destack/registry/object";
import type { ResourceRecord } from "@destack/resource";
import {
    canonicalize,
    Digest,
    type Identifier,
    type JsonObject,
    schema,
    Version,
} from "@destack/schema";
import settingPackage from "@destack/setting/package";
import workflowPackage from "@destack/workflow/package";

/** The placement epoch and copy sequence stored inside a space's main database. */
export const spacePosition = defineTable(
    "space_position",
    {
        /** The space's identifier, the single key of this database's row. */
        spaceId: text("space_id").primaryKey(),
        /** The placement epoch at which this machine serves the space. */
        epoch: integer("epoch").notNull(),
        /** Monotonic sequence incremented inside this database right before each upload. */
        sequence: integer("sequence").notNull(),
    },
    { restore: "none" },
);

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

/** A space's main database definition: kernel tables, replicas, events and ephemeral types. */
export class SpaceDatabase {
    /** The main database every space stores. */
    readonly main: ReturnType<typeof defineDatabase>;
    /** The tables every space replicates of packages a space can install. */
    readonly replicated: readonly Table[];
    /** The event kinds every space records. */
    readonly kinds: readonly EventKind[];
    /** The servers' ephemeral object types. */
    readonly ephemeral: readonly ObjectType[];

    /** Set the tables, replicas, event kinds and ephemeral types of spaces. */
    constructor(fields: Pick<SpaceDatabase, "main" | "replicated" | "kinds" | "ephemeral">) {
        // set the main database, replicated tables, event kinds and ephemeral types
        this.main = fields.main;
        this.replicated = fields.replicated;
        this.kinds = fields.kinds;
        this.ephemeral = fields.ephemeral;
    }

    /** Declare what every space stores before its installations: the kernel's tables and events. */
    static declare(): SpaceDatabase {
        return new SpaceDatabase({
            main: SpaceDatabase.main(),
            replicated: SpaceDatabase.replicas(),
            kinds: [call.eventKind()],
            ephemeral: [],
        });
    }

    /** Declare a space's main database before its installations: kernel tables and replicas. */
    static main(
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
        const installed = new Set(SpaceDatabase.replicas(additions));

        // store the stack's and the additions' other tables, the space's identity keys, epoch and calls
        const tables = [
            ...derived.tables,
            ...owned,
            identityKey,
            spacePosition,
            ...call.tables,
        ].filter((table) => !replicated.has(table) && (owned.has(table) || !installed.has(table)));

        return defineDatabase({
            name: MAIN_DATABASE,
            tables: [...new Set(tables)],
            replicated: [...replicated],
        });
    }

    /** List the tables a space replicates of installable packages, declared by its deploys. */
    static replicas(
        additions: {
            /** The types the space follows beside the stack's. */
            readonly follows?: readonly ObjectType[];
        } = {},
    ): readonly Table[] {
        // leave the tables the kernel replicates itself to the main schema
        const derived = spaceTables({ follows: additions.follows ?? [] });
        const kernel = new Set<Table>(KERNEL_REPLICATED);
        const replicated = derived.replicated ?? [];

        return [...new Set(replicated)].filter((table) => !kernel.has(table));
    }

    /** Read the position stored in this space's database, absent on pre-position databases. */
    static async readPosition(
        database: DatabaseConnection,
        spaceId: Identifier<"space">,
    ): Promise<{ readonly epoch: number; readonly sequence: number } | undefined> {
        const [row] = await database
            .select({ epoch: spacePosition.epoch, sequence: spacePosition.sequence })
            .from(spacePosition)
            .where(eq(spacePosition.spaceId, spaceId));

        return row === undefined ? undefined : { epoch: row.epoch, sequence: row.sequence };
    }

    /** Record the position stored in this space's database. */
    static async writePosition(
        database: DatabaseConnection,
        spaceId: Identifier<"space">,
        position: { readonly epoch: number; readonly sequence: number },
    ): Promise<void> {
        await database.transaction(
            async (transaction) => {
                await transaction
                    .insert(spacePosition)
                    .values({ spaceId, epoch: position.epoch, sequence: position.sequence })
                    .onConflictDoUpdate({
                        target: spacePosition.spaceId,
                        set: { epoch: position.epoch, sequence: position.sequence },
                    });
            },
            { isUnchecked: true },
        );
    }

    /** Read `space_position` directly from a SQLite file before opening or migrating it. */
    static readFilePosition(
        databasePath: string,
        spaceId: Identifier<"space">,
    ): { readonly epoch: number; readonly sequence: number } {
        // open with query_only (not readonly) so SQLite recovers uncheckpointed WAL frames after a crash
        const tableName = spacePosition[TABLE].sqlName;
        const handle = new Database(databasePath);
        try {
            handle.run("PRAGMA query_only = ON");
            const exists = handle
                .query<{ readonly name: string }, [string]>(
                    "SELECT name FROM sqlite_master WHERE type = 'table' AND name = ?",
                )
                .get(tableName);
            if (exists === null) {
                return { epoch: 0, sequence: 0 };
            }
            const row = handle
                .query<{ readonly epoch: number; readonly sequence: number }, [string]>(
                    `SELECT epoch, sequence FROM "${tableName}" WHERE space_id = ?`,
                )
                .get(spaceId);

            return row === null
                ? { epoch: 0, sequence: 0 }
                : { epoch: row.epoch, sequence: row.sequence };
        } finally {
            handle.close();
        }
    }

    /** Describe the tables a release requires. */
    describe({ packageId, protocols, types }: ReleaseTypes): DatabaseState {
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
            ...this.replicated.map((table) => table[TABLE].sqlName),
            ...this.main.replicated,
        ]);
        const isReplicated = (each: TableState) => replicated.has(each.table.name);
        const list = (dialect: "sqlite" | "postgresql") =>
            [...tables[dialect], ...described[dialect].filter(isReplicated)].map((each) =>
                isReplicated(each) ? replicatedState(each, dialect) : each,
            );

        return { tables: { sqlite: list("sqlite"), postgresql: list("postgresql") } };
    }

    /** List the replicas and the tables of a main database's states. */
    tables(
        states: readonly DatabaseState[],
        { dialect }: Pick<DatabaseConnection, "dialect">,
    ): (readonly TableState[])[] {
        const names = new Set(this.replicated.map((table) => table[TABLE].sqlName));
        const replicas = DatabaseState.of(this.replicated, { replicated: names });

        return [replicas, ...states].map((state) => state.tables[dialect]);
    }

    /** Digest a release's build and states, or the tables a checkout declares, as their stamp. */
    static async stamp(
        states: readonly Digest[],
        declare: () => Promise<readonly (readonly TableState[])[]>,
        { build, crypto }: Pick<Environment, "build" | "crypto">,
    ): Promise<Digest> {
        const isBuilt = build !== null && Version.isRelease(ENGINE);
        const stamped = isBuilt ? { build, states } : { declared: await declare() };

        return Digest.of(canonicalize(stamped), crypto);
    }
}

/** Store a space's main database in the space's own storage, on its one connection. */
export class SpaceDatabaseHost implements DatabaseHost {
    /** The provider code of the spaces' own databases. */
    readonly provider = SPACE_PROVIDER;
    /** The space's one connection. */
    readonly #database: DatabaseConnection;
    /** The reference of the space's own storage. */
    readonly #reference: string;
    /** The space's main database definition. */
    readonly #spaceDatabase: SpaceDatabase;
    /** Resolve a reference as the host of the machine's databases does, for local files. */
    readonly resolve?: (reference: string) => string;

    /** Serve a space's own storage on its connection, resolved as the machine's host. */
    constructor(
        database: DatabaseConnection,
        reference: string,
        resolve: ((reference: string) => string) | undefined,
        spaceDatabase: SpaceDatabase,
    ) {
        // set the connection, reference and space database definition
        this.#database = database;
        this.#reference = reference;
        this.#spaceDatabase = spaceDatabase;

        // resolve as the machine's host does, when it stores local files
        if (resolve !== undefined) {
            this.resolve = resolve;
        }
    }

    /** Point a space's main database at the space's own storage. */
    async provision(_record: ResourceRecord<typeof DatabaseKind>): Promise<{ reference: string }> {
        return { reference: this.#reference };
    }

    /** Drop the database's tables from the space's storage. */
    async destroy(record: ResourceRecord<typeof DatabaseKind>): Promise<void> {
        const opened = await this.open(record, []);
        await opened.migrate([]);
    }

    /** Describe the tables a stored state requires. */
    parse(stored: JsonObject): DatabaseState {
        return this.#spaceDatabase.describe(ReleaseTypes.parse(stored));
    }

    /** Diff the storage's applied state against the desired states, on the space's connection. */
    plan(
        record: ResourceRecord<typeof DatabaseKind>,
        desired: readonly DatabaseState[],
    ): Promise<DatabasePlan> {
        return DatabaseHandle.plan(
            this.#database,
            this.#spaceDatabase.tables(desired, this.#database),
            record.id,
        );
    }

    /** Apply a plan to the storage, refusing a stale plan. */
    apply(
        record: ResourceRecord<typeof DatabaseKind>,
        _desired: readonly DatabaseState[],
        plan: DatabasePlan,
    ): Promise<void> {
        return this.#database.apply(plan, record.id, record.scope);
    }

    /** Open the storage's desired tables on the space's connection, which stays open. */
    async open(
        record: ResourceRecord<typeof DatabaseKind>,
        desired: readonly DatabaseState[],
    ): Promise<DatabaseHandle> {
        return DatabaseHandle.open(
            this.#database,
            this.#spaceDatabase.tables(desired, this.#database),
            record.id,
            record.scope,
        );
    }
}
