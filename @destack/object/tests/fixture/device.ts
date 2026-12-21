import { TaskGroup } from "@destack/environment";
import { isDeepStrictEqual } from "node:util";
import { onTestFinished } from "@destack/test";
import { isNull } from "@destack/db";
import { TestDatabase } from "@destack/db/test";
import { type ObjectConnection } from "../../src/client/index.ts";
import { DeviceReplica, type DeviceClient } from "../../src/device/index.ts";
import { schema, type Identifier } from "@destack/schema";
import { edit, note, notebook, notesPackage } from "../../src/test/note.ts";
import { principal } from "@destack/access";
import { Scope, type Subject } from "@destack/sync";
import { TestCaller } from "../../src/test/caller.ts";
import { space } from "../../src/test/space.ts";
import { TestObjectStore, testBuiltin, worldTelemetry } from "../../src/test/index.ts";
import { implementPackage } from "../../src/server/implementation.ts";
import objectPackage from "../../src/package.ts";
import type { CapturedException } from "@destack/telemetry/test";
import type { Environment } from "@destack/environment";
import { Simulation } from "@destack/environment/simulation";

/** How long a device waits on the simulated clock for its replica to reach a value: a minute. */
const WAIT_MILLISECONDS = 60_000;

/** The space with the notes. */
export const spaceId = schema
    .identifier("space")
    .parse(`space-01996ab0-0000-7000-8000-00000000a00f`);

/** The object types a device replicates, by key. */
const DEVICE_OBJECTS = { notebook, note, edit };

/** How a device stores, pushes and runs: its storage and push budgets and its world. */
interface DeviceOptions {
    /** The most rows its storage keeps. */
    readonly storage?: { readonly rows: number };
    /** The most mutations one push sends. */
    readonly push?: { readonly mutations: number };
    /** The world it runs in. */
    readonly environment: Environment;
}

/** Serve the space's notes to bearer-identified users, in the vouched groups and a world. */
export async function serveNotes(
    options: {
        /** The simulated world the store runs in, its own by default. */
        readonly simulation?: Simulation;
        /** The node the store runs as in its world. */
        readonly node?: string;
        /** The groups each user's credential vouches for, by user. */
        readonly groups?: ReadonlyMap<string, readonly Subject[]>;
    } = {},
) {
    // store and serve the space's notes, public to anyone
    const objects = await TestObjectStore.open({
        packages: [
            await testBuiltin(implementPackage(objectPackage, {})),
            await testBuiltin(implementPackage(notesPackage, {})),
        ],
        scope: space.reference(Scope.universe.id, spaceId),
        ...options,
    });
    onTestFinished(() => objects[Symbol.asyncDispose]());

    // open devices in the store's world, reaching it as their users
    const connection = (user: Identifier<"user">, actors: readonly Subject[] = []) =>
        new TestCaller(objects, user, false, actors).connect(notesPackage);
    const websocket = (user: Identifier<"user">) => objects.as(user).websocket(notesPackage);
    const openDevice = (
        user: Identifier<"user">,
        queried?: readonly (typeof notebook | typeof note | typeof edit)[],
        {
            actors = [],
            ...device
        }: Omit<DeviceOptions, "environment"> & {
            /** The actors the user's grants delegate to, none by default. */
            readonly actors?: readonly Subject[];
        } = {},
    ) =>
        Device.open(user, connection(user, actors), queried, {
            ...device,
            environment: objects.environment,
        });

    return {
        connect: (user: Identifier<"user">) => objects.as(user).client(notesPackage),
        access: (user: Identifier<"user">) => objects.as(user).client(objectPackage),
        procedures: (user: Identifier<"user">) => objects.as(user).procedures(notesPackage),
        connection,
        websocket,
        authorize: (user: Identifier<"user">) => objects.as(user).authorize(notesPackage),
        openDevice,
        server: objects.server(notesPackage),
        database: objects.database,
        relations: objects.store.relations,
        environment: objects.environment,
        simulation: objects.simulation,
        clock: objects.clock,
    };
}

/** A user's device with notebooks and notes in a local database file. */
export class Device {
    /** The local database file. */
    readonly storage: TestDatabase;
    /** The objects the device replicates. */
    readonly client: DeviceClient<typeof DEVICE_OBJECTS>;
    /** The failures the world captured, such as pushing and following. */
    get errors(): CapturedException[] {
        return worldTelemetry(this.client.$environment).exceptions();
    }
    /** The running push and follow loops. */
    #tasks = new TaskGroup();

    /** Store a device's storage and objects. */
    private constructor(storage: TestDatabase, client: DeviceClient<typeof DEVICE_OBJECTS>) {
        this.storage = storage;
        this.client = client;
    }

    /** Open a user's device on a new local database file, offline until it goes online. */
    static async open(
        user: Identifier<"user">,
        remote: ObjectConnection,
        queried: readonly (typeof notebook | typeof note | typeof edit)[] = [notebook, note],
        options: DeviceOptions,
    ) {
        // create the local database in the device's world and replicate the space's notebooks and notes in it
        const { environment, ...rest } = options;
        const storage = await TestDatabase.create([], {
            environment: environment,
            dialect: "sqlite",
            storage: "file",
        });
        await DeviceReplica.migrate(storage.database, spaceId, DEVICE_OBJECTS);
        const client = await DeviceReplica.open({
            database: storage.database,
            objects: DEVICE_OBJECTS,
            scope: spaceId,
            caller: principal.user.reference("universe", user),
            ...rest,
            environment,
            remote,
        });
        for (const object of queried) {
            client.$collection(object).findMany().subscribe();
        }
        const device = new Device(storage, client);
        onTestFinished(() => device.close());

        return device;
    }

    /** Start pushing queued mutations and following the space. */
    online(): void {
        this.follow();
        this.push();
    }

    /** Start following the space, rebasing predictions onto what arrives. */
    follow(): void {
        this.#tasks.run((signal) => this.client.$follow(signal));
    }

    /** Start pushing queued mutations. */
    push(): void {
        this.#tasks.run((signal) => this.client.$push(signal));
    }

    /** Stop pushing and following and retain the queue and the replica. */
    async offline(): Promise<void> {
        await this.#tasks.close();
        this.#tasks = new TaskGroup();
    }

    /** Read the titles of the notes outside the trash the device has. */
    async titles(): Promise<string[]> {
        const rows = await this.client.$database
            .select({ title: note.table.title })
            .from(note.table)
            .where(isNull(note.table.deletedAt));

        return rows.map((row) => row.title).toSorted();
    }

    /** Wait at each commit of the device's database until a read returns the expected value. */
    async waitFor<Value>(read: () => Promise<Value>, expected: Value): Promise<void> {
        const { $database: database, $environment: environment } = this.client;
        const isReached = async () => isDeepStrictEqual(await read(), expected);
        await database.log.waitUntil(isReached, environment.clock.timeout(WAIT_MILLISECONDS));
    }

    /** Stop and remove the device. */
    async close(): Promise<void> {
        await this.offline();
        await this.client.$close();
        await this.storage.close();
    }
}
