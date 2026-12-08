import {
    CONTROL_TABLES,
    type ColumnBuilder,
    defineTable,
    index,
    integer,
    json,
    real,
    type TableStorage,
    text,
} from "@destack/db";
import { TestTelemetry } from "@destack/telemetry/test";
import { BlobStore, ControlLoop } from "@destack/db/database";
import { present, schema, toJsonSchema, type JsonValue } from "@destack/schema";
import { TestDatabase } from "@destack/db/test";
import { LocalKeyring } from "@destack/identity";
import { MemoryBlobStorage } from "@destack/resource";
import { DatabasePersonalKeyring } from "../store/personal-keyring.ts";
import {
    EventKind,
    type EventKeyFields,
    type EventKeyType,
    type EventKindDescription,
    type SettingRetention,
    eventColumns,
} from "../kind/kind.ts";
import { eventTables } from "../stack/db.ts";
import { EventStore } from "../store/store.ts";
import { Simulation, type SimulatedClock } from "@destack/environment/simulation";
import { testSimulationOptions } from "@destack/test/world";

/** When every fixture's clock starts: 1 October 2026, UTC. */
const START = Date.UTC(2026, 9, 1);

/** Build a test kind and its table: the event columns, and an indexed column per key. */
export function testKind<Fields extends EventKeyFields, Data extends JsonValue>(
    description: Omit<EventKindDescription<Fields, Data>, "table">,
    search: readonly string[] = [],
    buffer: TableStorage = "table",
): EventKind<Fields, Data> {
    // lay out a column per key beside the event columns
    const name = `event_${description.name.replaceAll("-", "_")}`;
    const keys = Object.entries(description.keys.shape);

    // build each key's column by its type, a map of entries as JSON
    const columns = Object.fromEntries(
        keys.map(([key, value]) => {
            // declare the column of the key's type under its snake-case name
            const column = snake(key);
            const type = readKeyType(value);
            const built =
                type === "text"
                    ? text(column)
                    : type === "integer"
                      ? integer(column)
                      : type === "real"
                        ? real(column)
                        : json(column, schema.jsonObject());

            return [key, built];
        }),
    );
    const builders: ReturnType<typeof eventColumns> & Readonly<Record<string, ColumnBuilder>> = {
        ...columns,
        ...eventColumns(),
    };
    const table = defineTable(
        name,
        builders,
        {
            log: buffer === "log" ? { retention: "checkpoint" } : { appendOnly: true },
            fullText: search,
            constraints: (built) => [
                index(`${name}_time`).on(built.scope, built.time, built.id),
                ...keys
                    .filter(([, value]) => readKeyType(value) !== "json")
                    .map(([key]) =>
                        index(`${name}_${snake(key)}`).on(
                            built.scope,
                            present(built[key], `the column of ${key}`),
                            built.time,
                        ),
                    ),
            ],
        },
        { package: description.package },
    );

    return new EventKind({ ...description, table });
}

/** Write a camel-case key in snake case, as its column is named. */
function snake(key: string): string {
    return key.replaceAll(/[A-Z]/gu, (letter) => `_${letter.toLowerCase()}`);
}

/** A host's events over a test database, memory blobs and keyring, on a clock the test sets. */
export class TestEventStore implements AsyncDisposable {
    /** The store. */
    readonly store: EventStore;
    /** The test database that stores the hot events, the catalog and people's keys. */
    readonly database: TestDatabase;
    /** The world the database and the controllers run in, which tests jump. */
    readonly simulation: Simulation;
    /** The blobs of the segments, in memory over the test database, on the fixture's clock. */
    readonly blobs: BlobStore<MemoryBlobStorage>;
    /** The telemetry that records the exceptions the store captures. */
    readonly telemetry: TestTelemetry;
    /** The stop of the store's control loop. */
    readonly #stop = new AbortController();
    /** The run of the store's control loop, its reports failing the world. */
    readonly #running: Promise<void>;

    /** Store opened events. */
    private constructor(
        open: (fixture: TestEventStore) => EventStore,
        database: TestDatabase,
        simulation: Simulation,
        telemetry: TestTelemetry,
    ) {
        // store the database, world and telemetry, then open the store on the fixture's blobs
        this.database = database;
        this.simulation = simulation;
        this.telemetry = telemetry;
        const environment = simulation.environment("events");
        this.blobs = new BlobStore({
            storage: new MemoryBlobStorage(environment.crypto),
            database: database.database,
            environment: { clock: simulation.clock },
        });
        this.store = open(this);

        // run the store's and the blobs' controllers until the stop, failing the world on any other end
        const controllers = [...this.store.controllers(), ...this.blobs.controllers()];
        const loop = new ControlLoop(this.store.database, [
            { controllers, projections: [], cursors: this.store.cursors() },
        ]);
        this.#running = loop.run(this.#stop.signal).catch((error: unknown) => {
            if (error !== this.#stop.signal.reason) {
                simulation.scheduler.fail(error);
            }
        });
    }

    /** Open events of some kinds over a fresh database, memory blobs and new keyring. */
    static async open(
        kinds: readonly EventKind[],
        settings?: SettingRetention,
    ): Promise<TestEventStore> {
        // migrate the kinds' tables and the control loop's on the fixture's clock
        const tables = [...eventTables(kinds), ...CONTROL_TABLES];
        const simulation = new Simulation({ ...testSimulationOptions(), seed: 1, start: START });
        const environment = simulation.environment("events");
        const database = await TestDatabase.create(tables, { environment });
        await database.database.migrate(tables);
        const keyring = await LocalKeyring.read(LocalKeyring.generate(environment), environment);

        // store every scope's segments in the fixture's blobs, on the fixture's clock
        return new TestEventStore(
            (fixture) =>
                new EventStore({
                    blobs: fixture.blobs,
                    kinds,
                    personal: new DatabasePersonalKeyring(database.database, keyring, environment),
                    ...(settings === undefined ? {} : { settings }),
                    environment: { clock: fixture.clock, telemetry: environment.telemetry },
                }),
            database,
            simulation,
            TestTelemetry.of(simulation.telemetry),
        );
    }

    /** The clock of the fixture's world. */
    get clock(): SimulatedClock {
        return this.simulation.clock;
    }

    /** Stop the control loop, then close the database. */
    async [Symbol.asyncDispose](): Promise<void> {
        // stop the loop, then close the database, the telemetry and the world
        this.#stop.abort();
        await this.#running;
        await this.database.close();
        this.telemetry[Symbol.dispose]();
        await this.simulation[Symbol.asyncDispose]();
    }
}

/** Read the column type of a test key's values, from its schema's JSON type. */
function readKeyType(key: schema.Schema): EventKeyType {
    // read the described types of the key and each of its alternatives, ignoring null
    const described = toJsonSchema(key);
    const types = [described, ...(described.anyOf ?? [])]
        .flatMap((each) => (typeof each === "object" ? [each.type].flat() : []))
        .filter((type) => type !== undefined && type !== "null");

    // map text, whole numbers, numbers and maps of entries to their columns
    const [type] = types;
    if (types.length !== 1) {
        throw new TypeError(`an event key has one type of value: ${JSON.stringify(described)}`);
    } else if (type === "object") {
        return "json";
    } else if (type === "string") {
        return "text";
    } else if (type === "integer") {
        return "integer";
    } else if (type === "number") {
        return "real";
    } else {
        throw new TypeError(
            `an event key must be text, a number or a map: ${JSON.stringify(described)}`,
        );
    }
}
