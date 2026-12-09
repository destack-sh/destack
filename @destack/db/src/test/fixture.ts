import {
    Simulation,
    type SimulationImage,
    type SimulationImageStore,
} from "@destack/environment/simulation";
import { type JsonValue, present, schema } from "@destack/schema";
import { beforeAll } from "@destack/test";
import { TelemetryScope } from "@destack/telemetry";
import { testImageStore } from "@destack/test/scenario";
import { testHost } from "@destack/test/host";
import { testSimulation, testSimulationOptions } from "@destack/test/world";
import { join } from "node:path";
import type * as declaration from "../declare/database.ts";
import type { Dialect } from "../dialect/dialect.ts";
import type { Model } from "../query/model.ts";
import type { Table } from "../table/table.ts";
import { TestDatabase } from "./database.ts";

/** The node a fixture world's databases run as. */
const WORLD_NODE = "world";

/** The longest a world's image build takes: 100 s, twice 3x the 15.9 s measured locally. */
const BUILD_MILLISECONDS = 100_000;

/** What a fixture world keeps of itself in its image: its value and the databases it opened. */
const WorldRecord = schema.object({
    /** What its build answered. */
    value: schema.json(),
    /** The keys of the databases its build opened as it ran. */
    volumes: schema.array(schema.string()),
});

/** One database of a fixture world: its declaration, or its tables. */
export type FixtureWorldDatabase = declaration.Database | readonly Table[];

/** The databases of a fixture world, by name. */
export type FixtureWorldDatabases = Readonly<Record<string, FixtureWorldDatabase>>;

/** The open databases of a fixture world, by its name for each. */
export type FixtureWorldStorage<Databases extends FixtureWorldDatabases> = {
    readonly [Name in keyof Databases]: TestDatabase<
        Databases[Name] extends declaration.Database<
            infer Models extends Readonly<Record<string, Model>>
        >
            ? Models
            : Readonly<Record<string, Model>>
    >;
};

/** What a fixture world's build runs in: its databases, a files directory and its world. */
export interface FixtureWorldBuild<Databases extends FixtureWorldDatabases> {
    /** The world's databases, by name. */
    readonly databases: FixtureWorldStorage<Databases>;
    /** The directory for the files the build writes, kept with the image. */
    readonly directory: string;
    /** The world the build runs in. */
    readonly simulation: Simulation;
    /** Open a database the build keeps by a key, with the volume tables. */
    readonly open: (key: string) => Promise<TestDatabase>;
    /** The variables of the run building it, such as the builds its world reads. */
    readonly variables: Readonly<Record<string, string>>;
}

// TODO #Architecture: build fixture worlds as scenarios of steps, which Driver.start images, then remove FixtureWorld
/** A world tests copy, which code builds once per run and the run's images keep. */
export interface FixtureWorld<Value extends JsonValue, Databases extends FixtureWorldDatabases> {
    /** The name of its image in the run, such as `account`. */
    readonly name: string;
    /** The tables of each database, by name. */
    readonly databases: Databases;
    /** The tables of each database the build opens as it runs, none when absent. */
    readonly volume?: FixtureWorldDatabase;
    /** The value every copy shares. */
    readonly value: schema.Schema<Value>;
    /** The seed of the world's randomness. */
    readonly seed: number;
    /** When the world starts, in UTC epoch milliseconds. */
    readonly start: number;
    /** Build the world's rows and files, answering what every copy shares. */
    readonly build: (world: FixtureWorldBuild<Databases>) => Promise<Value>;
}

/** A copy of a fixture world: its world restored, its databases copied, and its value. */
export interface FixtureWorldCopy<
    Value extends JsonValue,
    Databases extends FixtureWorldDatabases,
> {
    /** The world, restored at the build's end. */
    readonly simulation: Simulation;
    /** The world's databases, by name. */
    readonly databases: FixtureWorldStorage<Databases>;
    /** The databases the build opened as it ran, by key. */
    readonly volumes: ReadonlyMap<string, TestDatabase>;
    /** What the build answered. */
    readonly value: Value;
}

/** The run a fixture world's image builds in: its store, variables and database dialect. */
export interface FixtureWorldRun {
    /** The store of the run's images. */
    readonly store: SimulationImageStore;
    /** The variables of the run, such as the builds its world reads. */
    readonly variables: Readonly<Record<string, string>>;
    /** The dialect its databases use, the test's own when absent. */
    readonly dialect?: Dialect;
}

/** The build of a fixture world's image in a run. */
export type FixtureWorldImage = (run: FixtureWorldRun) => Promise<SimulationImage>;

/** The verbs of fixture worlds. */
export const FixtureWorld = {
    /** Read a fixture world's image in a run's store, building it in the run the first time. */
    async image<Value extends JsonValue, Databases extends FixtureWorldDatabases>(
        world: FixtureWorld<Value, Databases>,
        run: FixtureWorldRun,
    ): Promise<SimulationImage> {
        return await run.store.image(`world/${world.name}`, (directory: string) =>
            build(world, directory, run),
        );
    },

    /** Build a fixture world's image before a file's tests, outside any test's timeout. */
    prepare<Value extends JsonValue, Databases extends FixtureWorldDatabases>(
        world: FixtureWorld<Value, Databases>,
    ): void {
        beforeAll(async () => {
            await FixtureWorld.image(world, { store: await testImageStore(), variables: {} });
        }, BUILD_MILLISECONDS);
    },

    /** Copy a fixture world from the run's images, bridged when asked. */
    async copy<Value extends JsonValue, Databases extends FixtureWorldDatabases>(
        world: FixtureWorld<Value, Databases>,
        options: { readonly isBridged?: boolean } = {},
    ): Promise<FixtureWorldCopy<Value, Databases>> {
        // measure the copy on the host, as the world it copies does not exist yet
        const scope = TelemetryScope.of(import.meta.destack.package, testHost().telemetry);
        const attributes = { "destack.test.world": world.name };

        return await scope.span(
            "destack.test.world.copy",
            attributes,
            async () => {
                // read the world's image, building it once in the run
                const image = await FixtureWorld.image(world, {
                    store: await testImageStore(),
                    variables: {},
                });

                // restore the world at the build's end, copying its databases and volumes
                const simulation = testSimulation({ image, ...options });
                const record = WorldRecord.parse(simulation.restored("world"));
                const { databases, open } = await openAll(world, simulation, undefined);
                const volumes = new Map<string, TestDatabase>();
                for (const key of record.volumes) {
                    volumes.set(key, await open(key));
                }

                return { simulation, databases, volumes, value: world.value.parse(record.value) };
            },
            { level: "info" },
        );
    },
};

/** Build a fixture world in a fresh simulation, and image it below a directory. */
async function build<Value extends JsonValue, Databases extends FixtureWorldDatabases>(
    world: FixtureWorld<Value, Databases>,
    directory: string,
    run: FixtureWorldRun,
): Promise<SimulationImage> {
    // open the world and its databases, each mounted in its images
    await using simulation = new Simulation({
        ...testSimulationOptions(),
        seed: world.seed,
        start: world.start,
    });
    const { databases, open } = await openAll(world, simulation, run.dialect);
    const volumes: string[] = [];

    // build its rows and files in its own directory, keeping its value and the volumes it opened
    const files = join(directory, "files");
    await testHost().files.mkdir(files, { recursive: true });
    const value = await world.build({
        databases,
        directory: files,
        simulation,
        variables: run.variables,
        open: async (key) => {
            volumes.push(key);

            return await open(key);
        },
    });
    simulation.mount("world", async () => ({ value, volumes }));

    // image it once its work settled
    await simulation.idle();

    return await simulation.image(directory);
}

/** Open a world's databases mounted in its images, and how to open a volume by its key. */
async function openAll<Value extends JsonValue, Databases extends FixtureWorldDatabases>(
    world: FixtureWorld<Value, Databases>,
    simulation: Simulation,
    dialect: Dialect | undefined,
): Promise<{
    readonly databases: FixtureWorldStorage<Databases>;
    readonly open: (key: string) => Promise<TestDatabase>;
}> {
    // open each database by its name
    const environment = simulation.environment(WORLD_NODE);
    const opened: Record<string, TestDatabase> = {};
    for (const [name, tables] of Object.entries(world.databases)) {
        opened[name] = await TestDatabase.open(tables, {
            simulation,
            mount: `database/${name}`,
            environment,
            ...(dialect === undefined ? {} : { dialect }),
        });
    }

    // open a volume by its key with the volume tables
    const open = async (key: string) =>
        await TestDatabase.open(present(world.volume, `the volume tables of ${world.name}`), {
            simulation,
            mount: `volume/${key}`,
            environment,
            ...(dialect === undefined ? {} : { dialect }),
        });

    // oxlint-disable-next-line typescript/consistent-type-assertions, typescript/no-unsafe-type-assertion -- each name opened its declared tables
    return { databases: opened as FixtureWorldStorage<Databases>, open };
}
