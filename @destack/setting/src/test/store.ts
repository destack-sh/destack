import { principal } from "@destack/access";
import { DatabaseImage, TestDatabase } from "@destack/db/test";
import type { Environment } from "@destack/environment";
import type { Simulation } from "@destack/environment/simulation";
import { ObjectRemote } from "@destack/object/client";
import { type DeviceClient, DeviceReplica } from "@destack/object/device";
import type { ObjectType } from "@destack/object";
import { TestObjectStore, testSimulation } from "@destack/object/test";
import type { PackageId } from "@destack/package";
import { Identifier, present } from "@destack/schema";
import { onTestFinished } from "@destack/test";
import { testImageStore } from "@destack/test/scenario";
import { type ObjectReference, Scope, type Subject } from "@destack/sync";
import { deviceSetting, setting } from "../object/index.ts";
import { settingServer } from "../server/index.ts";
import type { Setting } from "../setting/index.ts";
import { settingRelease } from "./release.ts";

/** The name of a person's settings replica in a world's images. */
const REPLICA_MOUNT = "replica";

/** Serve setting values in a scope, checked against a release declaring some settings. */
export async function openSettingStore(options: {
    /** The settings the release declares, or a function returning them at each open. */
    readonly settings: readonly Setting[] | (() => readonly Setting[]);
    /** The scope the values live in, a new space by default. */
    readonly scope?: ObjectReference;
    /** The subjects owning the scope beside itself. */
    readonly owners?: readonly Subject[];
    /** The packages and versions the store opened releases of, in order. */
    readonly opened?: { readonly packageId: PackageId; readonly version?: string }[];
    /** The simulated world the store runs in, a new one by default. */
    readonly simulation?: Simulation;
    /** Its database's name in the world's images, none when it is never imaged. */
    readonly mount?: string;
}): Promise<TestObjectStore> {
    // serve the setting package against a release declaring the settings
    const { scope, settings, owners = [], opened, simulation, mount } = options;

    return await TestObjectStore.open({
        packages: [settingServer({ after: [] })],
        // open the release for each package and version, recording the open
        release: async (_view, _scope, packageId, version) => {
            opened?.push({ packageId, ...(version === undefined ? {} : { version }) });

            return await settingRelease(typeof settings === "function" ? settings() : settings);
        },
        ...(scope === undefined ? {} : { scope }),
        ...(simulation === undefined ? {} : { simulation }),
        ...(mount === undefined ? {} : { mount }),
        owners,
    });
}

/** Open a person's scope with their settings, on a device that synced it before. */
export async function openSettingReplica<
    const Objects extends Readonly<Record<string, ObjectType>>,
>(
    user: ObjectReference,
    environment: Environment,
    objects: Objects,
): Promise<
    DeviceClient<
        { readonly setting: typeof setting; readonly deviceSetting: typeof deviceSetting } & Objects
    >
> {
    // sync the person's empty settings once per run, and image their device's database
    const settings = { setting, deviceSetting };
    const images = await testImageStore();
    const image = await images.image(`@destack/setting/person/${user.id}`, async (directory) => {
        // serve and replicate them in a world of its own
        await using simulation = testSimulation();
        await using store = await openSettingStore({ settings: [], scope: user, simulation });
        await store.replicate(settings, { scope: user.id, caller: user, mount: REPLICA_MOUNT });

        return await simulation.image(directory);
    });

    // copy the device's database, which has the person's access rows, adding the scope's other types
    const all = { ...settings, ...objects };
    const mounted = present(image.mounts[REPLICA_MOUNT], "the imaged settings replica");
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
