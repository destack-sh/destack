import { principal } from "@destack/access";
import { type Environment, TaskGroup } from "@destack/environment";
import { ControlLoop, type Controller } from "@destack/db/database";
import { DatabaseImage, reconciliation, TestDatabase } from "@destack/db/test";
import { Identifier, present } from "@destack/schema";
import { onTestFinished } from "@destack/test";
import { testImageStore } from "@destack/test/scenario";
import { type ObjectReference, Scope } from "@destack/sync";
import type { ObjectStore } from "../server/store.ts";
import type { ObjectType } from "../object/object.ts";
import { type DeviceClient, DeviceReplica } from "../device/replica.ts";
import { ObjectRemote } from "../replica/remote.ts";
import { replicaRequest } from "../replica/request.ts";
import { TestObjectStore, type TestObjectStoreOptions } from "./store.ts";
import { testSimulation, worldTelemetry } from "./world.ts";

/** The name of a person's device replica in a world's images. */
const REPLICA_MOUNT = "replica";

/** A store's followed replicas and their loop. */
export interface ReplicaFollow {
    /** The followed replicas' keys, `<name> <scope>`. */
    readonly keys: readonly string[];
    /** The follows. */
    readonly tasks: TaskGroup;
}

/** Follow the replicas a store requests now, those a filter selects. */
export async function followReplicas(
    store: ObjectStore,
    options: {
        /** Select a requested replica's key to follow, every one when absent. */
        readonly isFollowed?: (key: string) => boolean;
    },
): Promise<ReplicaFollow> {
    // list the requests once as the sink's consumer does
    const subscriber = present(store.subscriber, "the store's subscriber");
    await store.sink.cursor(subscriber).take(reconciliation());
    const rows = await store.database.snapshot().read(replicaRequest).findMany();
    const keys = rows.map((row) => row.key).filter(options.isFollowed ?? (() => true));

    // follow the selected requests
    const follow: Controller<typeof replicaRequest> = {
        ...store.sink.controller(subscriber),
        when: { key: { in: [...keys] } },
    };
    const loop = new ControlLoop(store.database, [
        { controllers: [follow], projections: [], cursors: [] },
    ]);
    const tasks = new TaskGroup();
    tasks.run((signal) => loop.run(signal));

    return { keys, tasks };
}

/** Run a store's controllers and cursors until they settle, failing on a captured failure. */
export async function settleControl(store: ObjectStore): Promise<void> {
    // run the store's loop until it idles, from its position
    const telemetry = worldTelemetry(store.environment);
    const before = telemetry.exceptions().length;
    const tasks = new TaskGroup();
    tasks.run((signal) => store.run(signal));
    await store.idle();
    await tasks.close();

    // fail on any failure the loop captured meanwhile, as each one's name and message
    const failed = telemetry
        .exceptions()
        .slice(before)
        .map((exception) => `${exception.name}: ${exception.message}`);
    if (failed.length > 0) {
        telemetry.take();
        throw new AggregateError(failed, "the store's controllers failed");
    }
}

/** Open a person's device replica offline, copied from an image of its first sync with a store. */
export async function openOfflineReplica<
    const Served extends Readonly<Record<string, ObjectType>>,
    const Objects extends Readonly<Record<string, ObjectType>>,
>(
    user: ObjectReference,
    options: {
        /** The packages the store serves in the person's scope. */
        readonly packages: TestObjectStoreOptions["packages"];
        /** The types the store serves, which the image syncs. */
        readonly served: Served;
        /** The further types the device keeps locally. */
        readonly objects: Objects;
    },
    environment: Environment,
): Promise<DeviceClient<Served & Objects>> {
    // sync the person's scope once per run, and image the device's database
    const { packages, served, objects } = options;
    const images = await testImageStore();
    const key = `@destack/object/replica/${user.id}/${Object.keys(served).join(",")}`;
    const image = await images.image(key, async (directory) => {
        // serve and replicate it in a world of its own
        await using simulation = testSimulation();
        await using store = await TestObjectStore.open({ packages, scope: user, simulation });
        await store.replicate(served, { scope: user.id, caller: user, mount: REPLICA_MOUNT });

        return await simulation.image(directory);
    });

    // copy the device's database with the person's access rows, and add the further types
    const all = { ...served, ...objects };
    const mounted = present(image.mounts[REPLICA_MOUNT], "the imaged device replica");
    const storage = await TestDatabase.copy(
        DeviceReplica.tables(all),
        DatabaseImage.parse(mounted),
        environment,
    );
    await DeviceReplica.migrate(storage.database, user.id, all);

    // open it offline as the person on a new device
    const replica = await DeviceReplica.open({
        environment,
        database: storage.database,
        objects: all,
        scope: user.id,
        caller: user,
        device: principal.device.reference(
            Scope.universe.id,
            Identifier.create("device", environment),
        ),
        remote: ObjectRemote.unanswered(),
    });
    onTestFinished(async () => {
        await replica.$close();
        await storage.close();
    });

    // wait for the copied access rows, as reading the person's chain requires
    await replica.$ready;

    return replica;
}
