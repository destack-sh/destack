import type { Selector } from "@destack/scenario";
import { basename, join } from "node:path";
import postgres from "postgres";
import { testHost } from "@destack/test/host";
import { BunFileSystem } from "@destack/environment/bun";
import { type Simulation, SimulatedClock, SimulatedRandom } from "@destack/environment/simulation";
import { finished } from "node:stream/promises";
import { DatabaseConnection, type DatabaseEnvironment } from "../database/connection.ts";
import type { Model } from "../query/model.ts";
import { Dialect } from "../dialect/dialect.ts";
import { TABLE, Table } from "../table/table.ts";
import type * as declaration from "../declare/database.ts";
import { createStamp, createState, declareState, type TableState } from "../migration/state.ts";
import { DATABASE_FORMAT, DATABASE_MANAGER, STATE } from "../log/format.ts";
import * as sqlite from "../sqlite/host/connection.ts";
import * as postgresql from "../postgres/index.ts";
import { AesColumnCipher } from "../database/cipher.ts";
import { LOG_EPOCH } from "../log/schema.ts";
import { createLog } from "../log/trigger.ts";
import { sql } from "../sql/index.ts";
import { channelHub } from "../channel/channel.ts";
import { planTables, upsertPredefined } from "../migration/plan.ts";
import { type TestProject, testTarget } from "@destack/test";
import { type DigestCrypto, present, Uuid } from "@destack/schema";
import { DatabaseImage } from "./image.ts";
import { testImageStore } from "@destack/test/scenario";

/** The host the harness keeps files and schemas on, shared by the test processes of a run. */
const HOST = testHost();

/** The directory of migrated SQLite templates in a run's images, one per declared state. */
const TEMPLATE_DIRECTORY = "template";

/** The time a template migrates at, the Unix epoch, as a template is timeless. */
const TEMPLATE_START = 0;

/** The seed of every template's randomness, as a template is a function of its state. */
const TEMPLATE_SEED = 0;

// remove the databases of ended test processes, once per process before its first
BunFileSystem.prune("destack-test-");

/** The scope of every test database's rows. */
export const TEST_SCOPE = "test";

/** The cipher of every test database, a fixed key so schemas reused across test processes open. */
export const TEST_CIPHER = new AesColumnCipher(new Uint8Array(32).fill(7), HOST.random);

/** The connections a test process pools, past a world's 18 open transactions: 88 for 4 workers. */
const TEST_POOL_CONNECTIONS = 20;

/** How long a statement runs, in milliseconds: the hang limit of a bench, the longest tier. */
const STATEMENT_TIMEOUT_MILLISECONDS = 600_000;

/** How often the server looks for a client that is gone, in milliseconds. */
const CLIENT_CHECK_MILLISECONDS = 1000;

/** How long an unclaimed test schema stays for reuse, in milliseconds: an hour of runs. */
const SCHEMA_RETENTION_MILLISECONDS = 60 * 60 * 1000;

/** The mark a schema's stamp ends with once its release emptied it. */
const CLEAN_STAMP = "clean";

/** An isolated database for one test: a SQLite memory or file database, or a PostgreSQL schema. */
export class TestDatabase<
    Models extends Readonly<Record<string, Model>> = Readonly<Record<string, Model>>,
> {
    /** The first connection. */
    readonly database: ClosingConnection<Models>;
    /** Open another connection, absent for SQLite in memory. */
    readonly #open: TestConnector | undefined;
    /** Remove the database. */
    readonly #remove: () => Promise<void>;
    /** Write the database's rows into an image below a directory. */
    readonly #image: (directory: string) => Promise<DatabaseImage>;
    /** The close once started, which every later close awaits. */
    #closed: Promise<void> | undefined;
    /** The other open connections. */
    readonly #connections = new Set<ClosingConnection>();

    /** Create the test database. */
    private constructor(
        database: ClosingConnection<Models>,
        open: TestConnector | undefined,
        remove: () => Promise<void>,
        image: (directory: string) => Promise<DatabaseImage>,
    ) {
        // keep the connection and how to open, remove and image the database
        this.database = database;
        this.#open = open;
        this.#remove = remove;
        this.#image = image;
    }

    /** Open a test database mounted in a world, over its image's copy or migrated. */
    static async open<
        Models extends Readonly<Record<string, Model>> = Readonly<Record<string, Model>>,
    >(
        tables: declaration.Database<Models> | readonly Table[],
        options: TestDatabaseOptions & {
            /** The world it is mounted in. */
            readonly simulation: Simulation;
            /** Its name in the world's images. */
            readonly mount: string;
        },
    ): Promise<TestDatabase<Models>> {
        // copy it from the world's image, else create it migrated by default
        const { simulation, mount, environment } = options;
        const restored = simulation.restored(mount);
        const database =
            restored === undefined
                ? await TestDatabase.create(tables, { isMigrated: true, ...options })
                : await TestDatabase.copy(tables, DatabaseImage.parse(restored), environment);

        // write it into the world's images
        simulation.mount(mount, (directory) => database.#image(directory));

        return database;
    }

    /** Read the PostgreSQL server address the tests run against, refusing a run without one. */
    static address(): string {
        const address = HOST.process.variables["DESTACK_TEST_POSTGRES"];
        if (address === undefined || address === "") {
            throw new TypeError("DESTACK_TEST_POSTGRES has no PostgreSQL server address");
        }

        return address;
    }

    /** Create a test database unless it exists, through its server's maintenance database. */
    static async provision(database: string): Promise<void> {
        // name the test database, and reach its server through the maintenance database
        const address = new URL(database);
        const name = address.pathname.slice(1);
        address.pathname = "/postgres";

        // create it in the byte locale
        const maintenance = new postgresql.PostgresPool(address.href, HOST, { connections: 1 });
        try {
            await maintenance.create(name, HOST);
        } finally {
            await maintenance.end();
        }
    }

    /** Provision and prune the test PostgreSQL database when a project targets PostgreSQL. */
    static async setup(project: Pick<TestProject, "getProvidedContext">): Promise<void> {
        // create the test database on PostgreSQL, dropping schemas of ended runs
        if (TestDatabase.target(project) === "postgresql") {
            await TestDatabase.provision(TestDatabase.address());
            await TestDatabase.prune();
            await TestDatabase.close();
        }
    }

    /** Select a database's statements in its world's telemetry, by its unique namespace. */
    static statements(database: DatabaseConnection): Selector {
        return {
            name: "db.client.operation.duration",
            attributes: { "db.namespace": database.state.name },
        };
    }

    /** Read a table as of an earlier edition: the same table without the conversions after it. */
    static edition<Definition extends Table>(table: Definition, edition: number): Definition {
        // keep the conversions leading up to the edition
        const definition = table[TABLE];
        const convert = Object.fromEntries(
            Object.entries(definition.convert).filter(([leading]) => Number(leading) <= edition),
        );

        // declare the same table and columns under only those conversions
        const { declaration, options } = definition.declared(convert);
        const identity = {
            package: definition.package,
            name: definition.name,
            sqlName: definition.sqlName,
        };
        const earlier = new Table(identity, definition.columns, declaration, options);

        // oxlint-disable-next-line typescript/consistent-type-assertions, typescript/no-unsafe-type-assertion -- the same table and columns under fewer conversions
        return Object.assign(earlier, definition.columns) as unknown as Definition;
    }

    /** Read the database the test's project runs against, or a given project's in its setup. */
    static target(project?: Pick<TestProject, "getProvidedContext">): Dialect {
        return Dialect.parse(testTarget("database", project));
    }

    /** Create an isolated database, empty or migrated, in the project's database unless given. */
    static async create<
        Models extends Readonly<Record<string, Model>> = Readonly<Record<string, Model>>,
    >(
        tables: declaration.Database<Models> | readonly Table[],
        options: TestDatabaseOptions,
    ): Promise<TestDatabase<Models>> {
        // read the tables and the database, the project's unless given
        const declared = "tables" in tables ? tables.tables : tables;
        const dialect = options.dialect ?? TestDatabase.target();

        // claim or create a PostgreSQL schema, or open SQLite in memory or as a file copy
        if (dialect === "postgresql") {
            return TestDatabase.#postgres(declared, tables, options);
        } else if (options.isMigrated !== true && (options.storage ?? "memory") === "memory") {
            const memory = keyed(
                await sqlite.connectBunSqlite(":memory:", tables, {
                    environment: options.environment,
                }),
            );

            return new TestDatabase(
                memory,
                undefined,
                async () => {},
                async (directory) => {
                    // write the memory's rows into a file
                    const file = `${directory}.db`;
                    await options.environment.scheduler.run(() =>
                        HOST.files.mkdir(join(directory, ".."), { recursive: true }),
                    );
                    await memory.executeScript(`VACUUM INTO '${file}'`, new Set());

                    return { dialect: "sqlite", file };
                },
            );
        }

        return TestDatabase.#sqliteFile(declared, tables, options);
    }

    /** Copy one database of an image into a claimed schema or a temporary file. */
    static async copy<Models extends Readonly<Record<string, Model>>>(
        tables: declaration.Database<Models> | readonly Table[],
        source: DatabaseImage,
        environment: DatabaseEnvironment,
    ): Promise<TestDatabase<Models>> {
        const declared = "tables" in tables ? tables.tables : tables;

        return source.dialect === "postgresql"
            ? await TestDatabase.#postgres(
                  declared,
                  tables,
                  { isMigrated: true, environment },
                  source,
              )
            : await TestDatabase.#sqliteFile(declared, tables, { environment }, source.file);
    }

    /** Store SQLite in the caller's file, migrated when the file is new. */
    static async at<Models extends Readonly<Record<string, Model>>>(
        file: string,
        tables: declaration.Database<Models> | readonly Table[],
        environment: DatabaseEnvironment,
    ): Promise<TestDatabase<Models>> {
        // copy the migrated database into a new file
        const { scheduler } = environment;
        const declared = "tables" in tables ? tables.tables : tables;
        const isNew = !(await scheduler.run(() => HOST.files.exists(file)));
        if (isNew) {
            const template = await scheduler.waitUntil(
                sqliteTemplate(declared, false, replicatedOf(tables)),
            );
            await scheduler.run(() => HOST.files.copyFile(template, file));
        }

        // start a new file's log, and a new epoch of a reopened one's
        const log = isNew ? "restart" : "renew";

        return TestDatabase.#sqliteAt(file, tables, async () => {}, environment, log, TEST_SCOPE);
    }

    /** Drop the expired schemas no test claims. */
    static prune(): Promise<void> {
        return TestSchema.prune(TestDatabase.address());
    }

    /** Close the process's pools and claim sessions, releasing its claims. */
    static close(): Promise<void> {
        return TestServer.close();
    }

    /** Claim a migrated PostgreSQL schema reset to a template's rows, or create an empty one. */
    static async #postgres<Models extends Readonly<Record<string, Model>>>(
        declared: readonly Table[],
        tables: declaration.Database<Models> | readonly Table[],
        options: TestDatabaseOptions,
        template?: PostgresImage,
    ): Promise<TestDatabase<Models>> {
        // claim a migrated schema on the host, locked by the claim's session
        const address = TestDatabase.address();
        const { environment } = options;
        const { scheduler } = environment;
        if (options.isMigrated === true && declared.length > 0) {
            const state = declareState(declared, "postgresql", {
                isReplica: options.isReplica ?? false,
                replicated: replicatedOf(tables),
            });
            const epoch = Uuid.v7(environment);
            const schema = await scheduler.run(
                () =>
                    TestSchema.claim(
                        address,
                        state,
                        tables,
                        epoch,
                        options.scope ?? TEST_SCOPE,
                        template,
                    ),
                { isLong: true },
            );
            const open: TestConnector = (connected) => schema.connect(connected, environment);

            return new TestDatabase(
                await open(tables),
                open,
                () => schema.release(),
                (directory) =>
                    scheduler.run(() => imagePostgres(schema.server, schema.name, directory), {
                        isLong: true,
                    }),
            );
        }

        // create an empty schema for no tables or no migration, dropped once the database closes
        const schema = `test_${Uuid.v4(HOST.random).replaceAll("-", "")}`;
        const server = await scheduler.run(
            async () => {
                const created = await TestServer.of(address);
                await created.session.unsafe(`CREATE SCHEMA "${schema}"`);

                return created;
            },
            { isLong: true },
        );
        const open: TestConnector = (connected) => server.connect(schema, connected, environment);

        return new TestDatabase(
            await open(tables),
            open,
            async () => {
                await server.session.unsafe(`DROP SCHEMA "${schema}" CASCADE`);
            },
            (directory) =>
                scheduler.run(() => imagePostgres(server, schema, directory), { isLong: true }),
        );
    }

    /** Store SQLite in a temporary file, copied from a template's or the migrated database. */
    static async #sqliteFile<Models extends Readonly<Record<string, Model>>>(
        declared: readonly Table[],
        tables: declaration.Database<Models> | readonly Table[],
        options: TestDatabaseOptions,
        template?: string,
    ): Promise<TestDatabase<Models>> {
        // copy the template or the migrated database into a file named after its unique directory
        const { environment } = options;
        const { scheduler } = environment;
        const directory = await scheduler.run(() =>
            HOST.files.makeTemporaryDirectory(BunFileSystem.owned("destack-test-")),
        );
        const file = join(directory, `${basename(directory)}.db`);

        // migrate a template as a long operation, as it runs the world's effects
        const source =
            template ??
            (options.isMigrated === true
                ? await scheduler.waitUntil(
                      sqliteTemplate(declared, options.isReplica ?? false, replicatedOf(tables)),
                  )
                : undefined);
        if (source !== undefined) {
            await scheduler.run(() => HOST.files.copyFile(source, file));
        }

        // open it, a world's copy keeping its log epoch
        return TestDatabase.#sqliteAt(
            file,
            tables,
            () => scheduler.run(() => HOST.files.remove(directory, { recursive: true })),
            environment,
            template === undefined ? "restart" : "keep",
            options.scope ?? TEST_SCOPE,
        );
    }

    /** Store SQLite in a file, sharing one hub, removed as given once closed. */
    static async #sqliteAt<Models extends Readonly<Record<string, Model>>>(
        file: string,
        tables: declaration.Database<Models> | readonly Table[],
        remove: () => Promise<void>,
        environment: DatabaseEnvironment,
        log: "restart" | "renew" | "keep",
        scope: string,
    ): Promise<TestDatabase<Models>> {
        // share each named channel through one hub
        const openChannel = channelHub<unknown>();
        const open: TestConnector = async (connected) => {
            // commit without syncing the file, which a test database has no use for
            const opened = await sqlite.connectBunSqlite(file, connected, {
                openChannel,
                environment,
            });
            await opened.executeScript("PRAGMA synchronous = OFF", new Set());

            return keyed(opened);
        };

        // open it, reading whether it keeps a log
        const database = await open(tables);
        const [logged] = await database.all(
            sql`SELECT name FROM sqlite_master WHERE name = ${LOG_EPOCH}`,
        );

        // start a copied template's log as a new database's in its owner's scope
        if (logged !== undefined && log === "restart") {
            await database.log.restart(scope);
        }
        // start a new epoch of a reopened file's log, keeping a world's copy's as it was
        else if (logged !== undefined && log === "renew") {
            await database.log.renew();
        }

        return new TestDatabase(database, open, remove, async (directory) => {
            // checkpoint the log into the file, then copy it
            const copied = `${directory}.db`;
            await database.executeScript("PRAGMA wal_checkpoint(TRUNCATE)", new Set());
            await environment.scheduler.run(async () => {
                await HOST.files.mkdir(join(directory, ".."), { recursive: true });
                await HOST.files.copyFile(file, copied);
            });

            return { dialect: "sqlite", file: copied };
        });
    }

    /** Open another connection to the same database. */
    async connect<Other extends Readonly<Record<string, Model>>>(
        tables: declaration.Database<Other> | readonly Table[],
    ): Promise<ClosingConnection<Other>> {
        // require a reachable database
        const open = this.#open;
        if (open === undefined) {
            throw new TypeError("an in-memory SQLite database has no further connections");
        }

        // track the connection
        const connection = await open(tables);
        this.#connections.add(connection);

        return connection;
    }

    /** The tables the first connection declares, which a copy reads. */
    get tables(): readonly Table[] {
        return this.database.tables;
    }

    /** Close every connection and remove the database. */
    close(): Promise<void> {
        // close once, a later close awaiting the first
        this.#closed ??= this.#close();

        return this.#closed;
    }

    /** Close the database once. */
    async #close(): Promise<void> {
        // close the connections, then remove the database on its scheduler
        await Promise.all([...this.#connections].map((connection) => connection.close()));
        const { scheduler } = this.database.state.environment;
        await this.database.close();
        await scheduler.run(() => this.#remove(), { isLong: true });
    }
}

/** The options of a test database. */
export interface TestDatabaseOptions {
    /** The database, the project's by default, given only by tests of one database's behavior. */
    readonly dialect?: Dialect;
    /** Where empty SQLite lives. */
    readonly storage?: "memory" | "file";
    /** Whether the database starts migrated to its tables. */
    readonly isMigrated?: boolean;
    /** The scope of a migrated database's rows, `test` by default. */
    readonly scope?: string;
    /** Whether it migrates as a replica, without trees and references. */
    readonly isReplica?: boolean;
    /** The environment its log stamps changes and draws tokens in, its store's. */
    readonly environment: DatabaseEnvironment;
}

/** A PostgreSQL database's image: COPY files of its rows, its sequences and its log's identity. */
type PostgresImage = Extract<DatabaseImage, { readonly dialect: "postgresql" }>;

/** A migrated schema one test database claims, its session with the claim's lock. */
class TestSchema {
    /** The process's server, whose session has the claim's lock. */
    readonly server: TestServer;
    /** The schema's name. */
    readonly name: string;
    /** The relations and applied state the schema was claimed with. */
    readonly shape: TestSchemaShape;
    /** Store a claimed schema with its session and shape. */
    private constructor(server: TestServer, name: string, shape: TestSchemaShape) {
        // store the claim's server, schema and shape
        this.server = server;
        this.name = name;
        this.shape = shape;
    }

    /** Claim a migrated schema reset to a template's rows: a free one, else a new one. */
    static async claim(
        address: string,
        state: readonly TableState[],
        tables: declaration.Database | readonly Table[],
        epoch: string,
        scope: string,
        template?: PostgresImage,
    ): Promise<TestSchema> {
        // derive the schema names from the digest of the format, the state, its statements, log and records
        const server = await TestServer.of(address);
        const { session } = server;
        const created = planTables({
            applied: [],
            existing: [],
            declared: state,
            dialect: "postgresql",
            changed: new Set(),
            empty: new Set(),
        });
        const layout = JSON.stringify([
            DATABASE_FORMAT.tag,
            state,
            created.steps.map((step) => step.statements),
            createLog("postgresql"),
            createState(),
            createStamp(),
        ]);
        const prefix = `test_s${(await digestOf(layout, HOST.crypto)).slice(0, 16)}_`;

        // claim a free schema of the same state whose shape still matches its stamp, clean ones first
        const listed = await session<{ name: string }[]>`
            SELECT nspname AS name FROM pg_namespace WHERE starts_with(nspname, ${prefix})
            ORDER BY obj_description(oid, 'pg_namespace') LIKE ${`% ${CLEAN_STAMP}`} DESC`;
        for (const { name } of listed) {
            if (await server.claimListed(name)) {
                // read the shape of a schema whose migration finished, which its stamp marks last
                const stamp = await readStamp(session, name);
                const shape = stamp === undefined ? undefined : await readShape(session, name);
                if (
                    stamp !== undefined &&
                    shape !== undefined &&
                    stamp.digest === (await digestOf(shape.fingerprint, HOST.crypto))
                ) {
                    // mark it dirty while claimed, then fill it, emptying it first unless its release did
                    const schema = new TestSchema(server, name, shape);
                    await schema.#stamp(false);
                    await schema.#reset(state, epoch, scope, template, stamp.isClean);

                    return schema;
                }
                await server.drop(name);
            }
        }

        // create and migrate a new schema with its claim time
        const name = `${prefix}${Uuid.v4(HOST.random).replaceAll("-", "")}`;
        await server.claim(name);
        await session.unsafe(`CREATE SCHEMA "${name}"`);
        const database = await server.connect(name, tables, templateEnvironment());
        await database.apply(
            await database.plan({ declared: state }, DATABASE_MANAGER),
            DATABASE_MANAGER,
            TEST_SCOPE,
        );
        await database.close();
        const schema = new TestSchema(server, name, await readShape(session, name));
        await schema.#stamp(false);

        // start its log at the claim's epoch, as a migration draws a fixed one
        await schema.#reset(state, epoch, scope, template, template === undefined);

        return schema;
    }

    /** Drop the expired schemas no test claims. */
    static async prune(address: string): Promise<void> {
        // list the claimed schemas past retention
        const server = await TestServer.of(address);
        const { session } = server;
        const expired = HOST.clock.now() - SCHEMA_RETENTION_MILLISECONDS;
        const schemas = await session<{ name: string }[]>`
            SELECT nspname AS name FROM pg_namespace
            WHERE starts_with(nspname, 'test_s')
                AND split_part(coalesce(obj_description(oid, 'pg_namespace'), '0'), ' ', 1)::bigint < ${expired}`;

        // drop each one no session has claimed
        for (const { name } of schemas) {
            if (await server.claimListed(name)) {
                await server.drop(name);
            }
        }
    }

    /** Connect to the schema on the process's pool. */
    connect<Models extends Readonly<Record<string, Model>>>(
        tables: declaration.Database<Models> | readonly Table[],
        environment: DatabaseEnvironment,
    ): Promise<ClosingConnection<Models>> {
        return this.server.connect(this.name, tables, environment);
    }

    /** Release the claim once the schema is emptied in the background, off the test's time. */
    release(): Promise<void> {
        // empty and release it
        (async () => {
            await this.server.session.unsafe(`SET LOCAL session_replication_role = replica;
                ${this.#emptying().join("\n")}`);
            await this.#stamp(true);
            await this.server.release(this.name);
        })().catch(reportError);

        return Promise.resolve();
    }

    /** Stamp the schema with its claim time, its shape's digest, and whether it is empty. */
    async #stamp(isClean: boolean): Promise<void> {
        const digest = await digestOf(this.shape.fingerprint, HOST.crypto);
        const clean = isClean ? ` ${CLEAN_STAMP}` : "";
        await this.server.session.unsafe(
            `COMMENT ON SCHEMA "${this.name}" IS '${HOST.clock.now()} ${digest}${clean}'`,
        );
    }

    /** Write the statements emptying the tables and restarting the sequences. */
    #emptying(): string[] {
        // empty every table but the state and the log's identity, then restart the counters
        const quoted = (name: string) => `"${this.name}"."${name}"`;
        const emptied = this.shape.relations.filter(
            (relation) =>
                relation.kind !== "S" && relation.name !== STATE && relation.name !== LOG_EPOCH,
        );
        const sequences = this.shape.relations.filter((relation) => relation.kind === "S");

        return [
            ...emptied.map((table) => `DELETE FROM ${quoted(table.name)};`),
            ...sequences.map((sequence) => `ALTER SEQUENCE ${quoted(sequence.name)} RESTART;`),
        ];
    }

    /** Replace the rows with an image's and its log, or start a new log at an epoch in a scope. */
    async #reset(
        state: readonly TableState[],
        epoch: string,
        scope: string,
        image: PostgresImage | undefined,
        isClean: boolean,
    ): Promise<void> {
        // empty the schema unless its release did
        const quoted = (name: string) => `"${this.name}"."${name}"`;
        const emptying = isClean ? [] : this.#emptying();

        // write the predefined rows and a new epoch without triggers
        if (image === undefined) {
            const predefined = state.flatMap((table) =>
                upsertPredefined(table).map((statement) => `${statement};`),
            );
            await this.server.session.unsafe(`SET LOCAL session_replication_role = replica;
                SET LOCAL search_path = "${this.name}";
                ${emptying.join("\n")}
                ${predefined.join("\n")}
                UPDATE ${quoted(LOG_EPOCH)} SET (log, epoch, scope) = ('${epoch}', '${epoch}', '${scope}') WHERE slot = 1;`);
        }
        // copy the image's rows, sequences and log identity in one transaction without triggers
        else {
            await this.server.session.begin(async (transaction) => {
                // empty the schema without triggers
                await transaction.unsafe(`SET LOCAL session_replication_role = replica;
                    ${emptying.join("\n")}`);

                // copy each table's rows from its file
                for (const [table, columns] of Object.entries(image.columns)) {
                    const rows = await HOST.files.readFile(join(image.directory, `${table}.copy`));
                    const writable = await transaction
                        .unsafe(`COPY ${quoted(table)} (${columns}) FROM STDIN`)
                        .writable();
                    writable.end(rows);
                    await finished(writable);
                }

                // move each sequence to its position
                for (const [sequence, { value, isCalled }] of Object.entries(image.sequences)) {
                    await transaction.unsafe(
                        `SELECT setval('${quoted(sequence)}', ${value}, ${String(isCalled)})`,
                    );
                }

                // take the log's identity
                await transaction.unsafe(
                    `UPDATE ${quoted(LOG_EPOCH)} SET (log, epoch, scope) = ('${image.log.log}', '${image.log.epoch}', '${image.log.scope}') WHERE slot = 1`,
                );
            });
        }
    }
}

/** A test server of this process: one pool for every schema, one session for every claim. */
class TestServer {
    /** The servers of this process, by address, each opened once its database exists. */
    static readonly #servers = new Map<string, Promise<TestServer>>();
    /** The pool every test database of the process runs on, each in its schema. */
    readonly pool: postgresql.PostgresPool;
    /** The session with the process's schema claims as advisory locks. */
    readonly session: postgres.Sql;
    /** The schemas the process claims, as a session's advisory lock is reentrant. */
    readonly #claimed = new Set<string>();

    /** Open a server's pool and claim session. */
    private constructor(address: string) {
        // commit without waiting for the WAL flush, and end a statement whose test is over
        this.pool = new postgresql.PostgresPool(address, HOST, {
            connections: TEST_POOL_CONNECTIONS,
            settings: {
                synchronous_commit: "off",
                statement_timeout: String(STATEMENT_TIMEOUT_MILLISECONDS),
                client_connection_check_interval: String(CLIENT_CHECK_MILLISECONDS),
            },
        });
        this.pool.use();

        // open one session for the process's claims, as its advisory locks end with its connection
        this.session = postgres(address, {
            max: 1,
            max_lifetime: null,
            fetch_types: false,
            onnotice: postgresql.reportNotices(HOST.telemetry),
        });
    }

    /** Find or open the process's server at an address, creating its database first. */
    static of(address: string): Promise<TestServer> {
        // reuse the server opened before
        const known = TestServer.#servers.get(address);
        if (known !== undefined) {
            return known;
        }

        // open the address's server once its database exists
        const server = TestDatabase.provision(address).then(() => new TestServer(address));
        TestServer.#servers.set(address, server);

        return server;
    }

    /** Close every server of this process: its pool, then its claim session. */
    static async close(): Promise<void> {
        // forget the servers, then end each one's connections
        const servers = [...TestServer.#servers.values()];
        TestServer.#servers.clear();
        for (const opened of servers) {
            const server = await opened;
            await server.pool.end();
            await server.session.end();
        }
    }

    /** Connect to a schema on the pool. */
    async connect<Models extends Readonly<Record<string, Model>>>(
        schema: string,
        tables: declaration.Database<Models> | readonly Table[],
        environment: DatabaseEnvironment,
    ): Promise<ClosingConnection<Models>> {
        return keyed(await postgresql.connectPostgres(this.pool, tables, { environment, schema }));
    }

    /** Claim a schema, reporting whether no other process or test claims it. */
    async claim(name: string): Promise<boolean> {
        // refuse a schema this process claims already, marking it before the lock answers
        if (this.#claimed.has(name)) {
            return false;
        }
        this.#claimed.add(name);

        // take its advisory lock, dropping the mark when the lock fails or another process has it
        let isLocked: unknown;
        try {
            isLocked = (
                await this.session`SELECT pg_try_advisory_lock(hashtext(${name}))`.values()
            )[0]?.[0];
        } finally {
            if (isLocked !== true) {
                this.#claimed.delete(name);
            }
        }
        if (typeof isLocked !== "boolean") {
            throw new TypeError("the advisory lock returned no boolean");
        }

        return isLocked;
    }

    /** Claim a listed schema, reporting whether it was free and still exists. */
    async claimListed(name: string): Promise<boolean> {
        // claim the name, or leave one another test or process claims
        if (!(await this.claim(name))) {
            return false;
        }

        // release a name another session dropped after the listing
        const isPresent: unknown = (
            await this.session`SELECT to_regnamespace(${name}) IS NOT NULL`.values()
        )[0]?.[0];
        if (typeof isPresent !== "boolean") {
            throw new TypeError("the schema lookup returned no boolean");
        } else if (!isPresent) {
            await this.release(name);
        }

        return isPresent;
    }

    /** Release a schema's claim. */
    async release(name: string): Promise<void> {
        // refuse to release a claim the session no longer has
        const isUnlocked: unknown = (
            await this.session`SELECT pg_advisory_unlock(hashtext(${name}))`.values()
        )[0]?.[0];
        if (isUnlocked !== true) {
            throw new TypeError(`the claim of '${name}' was lost`);
        }
        this.#claimed.delete(name);
    }

    /** Drop a claimed schema, then release its claim. */
    async drop(name: string): Promise<void> {
        await this.session.unsafe(`DROP SCHEMA "${name}" CASCADE`);
        await this.release(name);
    }
}

/** Digest a text as hexadecimal SHA-256. */
async function digestOf(text: string, crypto: DigestCrypto): Promise<string> {
    const bytes = new TextEncoder().encode(text);

    return new Uint8Array(await crypto.digest("SHA-256", bytes)).toHex();
}

/** Write a schema's rows as COPY files below a directory, with its sequences and log identity. */
async function imagePostgres(
    server: TestServer,
    schema: string,
    directory: string,
): Promise<PostgresImage> {
    // copy each stored table but the state and the log's identity into its own file
    const { session } = server;
    await HOST.files.mkdir(directory, { recursive: true });
    const columns = Object.fromEntries(
        Object.entries(await readColumns(session, schema)).filter(
            ([table]) => table !== STATE && table !== LOG_EPOCH,
        ),
    );
    for (const [table, listed] of Object.entries(columns)) {
        const chunks: Uint8Array[] = [];
        const readable = await session
            .unsafe(`COPY (SELECT ${listed} FROM "${schema}"."${table}") TO STDOUT`)
            .readable();
        for await (const chunk of readable) {
            // keep each chunk of bytes, refusing anything else
            if (!(chunk instanceof Uint8Array)) {
                throw new TypeError(`copying table '${table}' gave other than bytes`);
            }
            chunks.push(chunk);
        }
        await HOST.files.writeFile(join(directory, `${table}.copy`), Buffer.concat(chunks));
    }

    // read each sequence's position and the log's identity
    const { relations } = await readShape(session, schema);
    const sequences: Record<string, { value: string; isCalled: boolean }> = {};
    for (const { name } of relations.filter((relation) => relation.kind === "S")) {
        const [position] = await session<{ value: string; isCalled: boolean }[]>`
            SELECT last_value::text AS value, is_called AS "isCalled" FROM ${session(schema)}.${session(name)}`;
        sequences[name] = present(position, `the position of sequence ${name}`);
    }
    const [log] = await session<{ log: string; epoch: string; scope: string }[]>`
        SELECT log::text AS log, epoch::text AS epoch, scope FROM ${session(schema)}.${session(LOG_EPOCH)} WHERE slot = 1`;

    return {
        dialect: "postgresql",
        directory,
        columns,
        sequences,
        log: present(log, `the log identity of schema ${schema}`),
    };
}

/** Read a schema's shape digest once its migration finished, absent before. */
async function readStamp(
    session: postgres.Sql,
    name: string,
): Promise<{ readonly digest: string; readonly isClean: boolean } | undefined> {
    // read the comment's digest and clean mark
    const comment: unknown = (
        await session`SELECT obj_description(to_regnamespace(${name}), 'pg_namespace')`.values()
    )[0]?.[0];
    const [, digest, mark] = typeof comment === "string" ? comment.split(" ") : [];

    return digest === undefined ? undefined : { digest, isClean: mark === CLEAN_STAMP };
}

/** Read the stored columns of a schema's tables, quoted and listed in declared order. */
async function readColumns(
    session: postgres.Sql,
    schema: string,
): Promise<Readonly<Record<string, string>>> {
    const rows = await session<{ table: string; columns: string }[]>`
        SELECT table_name AS table, string_agg(quote_ident(column_name::text), ', ' ORDER BY ordinal_position) AS columns
        FROM information_schema.columns
        WHERE table_schema = ${schema} AND is_generated = 'NEVER'
        GROUP BY table_name`;

    return Object.fromEntries(rows.map((row) => [row.table, row.columns]));
}

/** Read a schema's tables, sequences and applied state for the migration plan to compare. */
async function readShape(session: postgres.Sql, name: string): Promise<TestSchemaShape> {
    // read the relations through the namespace dependency index
    const relations = await session<TestRelation[]>`
        SELECT c.relname AS name, c.relkind AS kind
        FROM pg_depend d JOIN pg_class c ON c.oid = d.objid
        WHERE d.classid = 'pg_class'::regclass AND d.refclassid = 'pg_namespace'::regclass
            AND d.refobjid = ${name}::regnamespace AND c.relkind IN ('r', 'p', 'S')
        ORDER BY c.relname`;

    // digest the applied state
    const digest: unknown = (
        await session`
        SELECT md5(string_agg("table" || ':' || state, ',' ORDER BY "table"))
        FROM ${session(name)}.${session(STATE)}`.values()
    )[0]?.[0];
    if (typeof digest !== "string" && digest !== null) {
        throw new TypeError("the applied state digest is not text");
    }

    return { relations, fingerprint: JSON.stringify([relations, digest]) };
}

/** The relations and applied state of a migrated test schema. */
interface TestSchemaShape {
    /** The tables and sequences by name. */
    readonly relations: readonly TestRelation[];
    /** The relations and applied state as one comparable text. */
    readonly fingerprint: string;
}

/** A table or sequence of a test schema. */
interface TestRelation {
    /** The relation name. */
    readonly name: string;
    /** The relation kind: `r` for a table, `p` for a partitioned table, `S` for a sequence. */
    readonly kind: "r" | "p" | "S";
}

/** Read the SQL names of the tables a declared database replicates, none for bare tables. */
function replicatedOf(tables: declaration.Database | readonly Table[]): ReadonlySet<string> {
    return "tables" in tables ? tables.replicated : new Set<string>();
}

/** Take the host's effects at a paused clock and seeded randomness, for a template. */
function templateEnvironment(): DatabaseEnvironment {
    return {
        ...HOST,
        clock: new SimulatedClock(TEMPLATE_START),
        random: new SimulatedRandom(TEMPLATE_SEED),
    };
}

/** Migrate a SQLite file once per declaration, stored in the run's images under its stamp. */
async function sqliteTemplate(
    tables: readonly Table[],
    isReplica: boolean,
    replicated: ReadonlySet<string>,
): Promise<string> {
    // key the file by the declaration's stamp, as a page's templates are
    const options = { isReplica, replicated, others: [] };
    const stamp = await DatabaseConnection.stamp(tables, options, "sqlite", templateEnvironment());
    const directory = join((await testImageStore()).directory, TEMPLATE_DIRECTORY);
    const file = join(directory, `${stamp}.db`);

    // reuse the file another test migrated for the state and log
    if (await HOST.files.exists(file)) {
        return file;
    }

    // migrate a file on the host in a directory of its own, folding its WAL in, as setup every world shares
    const building = join(directory, Uuid.v7(HOST));
    await HOST.files.mkdir(building, { recursive: true });
    const written = join(building, "template.db");
    const database = await sqlite.connectBunSqlite(written, tables, {
        environment: templateEnvironment(),
    });
    await database.migrate(tables, { ...options, scope: TEST_SCOPE });
    await database.executeScript("PRAGMA journal_mode = DELETE", new Set());
    await database.close();

    // move the file in whole, then remove its directory with the index file macOS's SQLite leaves
    await HOST.files.rename(written, file);
    await HOST.files.remove(building, { recursive: true });

    return file;
}

/** A connection to a test database, closed by its test. */
type ClosingConnection<
    Models extends Readonly<Record<string, Model>> = Readonly<Record<string, Model>>,
> = DatabaseConnection<Models> & { readonly close: () => Promise<void> };

/** Open a connection to a test database. */
type TestConnector = <Models extends Readonly<Record<string, Model>>>(
    tables: declaration.Database<Models> | readonly Table[],
) => Promise<ClosingConnection<Models>>;

/** Key a test database's sensitive columns with the test cipher. */
function keyed<Database extends DatabaseConnection>(database: Database): Database {
    database.key(TEST_CIPHER);

    return database;
}
