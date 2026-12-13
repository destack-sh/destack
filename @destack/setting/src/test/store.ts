import { TaskGroup } from "@destack/environment";
import { principal } from "@destack/access";
import { connectBunSqlite } from "@destack/db/bun";
import { DeviceReplica, type DeviceClient } from "@destack/object/device";
import { TestObjectStore } from "@destack/object/test";
import type { Simulation } from "@destack/environment/simulation";
import type { PackageId } from "@destack/package";
import { Identifier } from "@destack/schema";
import { onTestFinished } from "@destack/test";
import { type ObjectReference, Scope, type Subject } from "@destack/sync";
import { deviceSetting, setting } from "../object/index.ts";
import settingPackage from "../package.ts";
import { settingServer } from "../server/index.ts";
import type { Setting } from "../setting/index.ts";
import { release } from "./release.ts";

/** Serve setting values in a scope, checked against a release declaring some settings. */
export async function openSettings(options: {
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
}): Promise<TestObjectStore> {
    // serve the setting package against a release declaring the settings
    const { scope, settings, owners = [], opened, simulation } = options;

    return await TestObjectStore.open({
        packages: [settingServer({ after: [] })],
        // open the release for each package and version, recording the open
        release: async (_view, _scope, packageId, version) => {
            opened?.push({ packageId, ...(version === undefined ? {} : { version }) });

            return await release(typeof settings === "function" ? settings() : settings);
        },
        ...(scope === undefined ? {} : { scope }),
        ...(simulation === undefined ? {} : { simulation }),
        owners,
    });
}

/** Follow a scope's values as a caller on a device, once the access rows arrive. */
export async function followScope(
    served: TestObjectStore,
    scope: string,
    caller: ObjectReference,
    device: Identifier<"device"> = Identifier.create("device", served.environment),
): Promise<
    DeviceClient<{
        readonly setting: typeof setting;
        readonly deviceSetting: typeof deviceSetting;
    }>
> {
    // replicate the scope's values into a local database beside the device's values
    const local = await connectBunSqlite(
        ":memory:",
        DeviceReplica.tables({ setting, deviceSetting }),
        { environment: served.environment },
    );
    onTestFinished(() => local.close());
    await DeviceReplica.migrate(local, scope, { setting, deviceSetting });
    const client = await DeviceReplica.open({
        environment: served.environment,
        database: local,
        objects: { setting, deviceSetting },
        scope,
        caller,
        device: principal.device.reference(Scope.universe.id, device),
        remote: served.as(caller).connect(settingPackage, { scope }),
    });

    // run the replica until the store closes
    const controller = new AbortController();
    const tasks = new TaskGroup(controller.signal);
    tasks.run((signal) => client.$run(signal));
    served.defer(async () => {
        controller.abort();
        await tasks.join();
        await client.$close();
    });

    // wait until the scope's access replica arrives, as following its chain requires
    await local.log.waitUntil(
        async () => (await client.$access.position(local)) !== undefined,
        controller.signal,
    );

    return client;
}
