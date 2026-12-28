import { principal } from "@destack/access";
import { connectBunSqlite } from "@destack/db/sqlite/host";
import type { ObjectType } from "@destack/object";
import { ObjectRemote } from "@destack/object/client";
import { DeviceReplica, type DeviceClient } from "@destack/object/device";
import { Identifier } from "@destack/schema";
import { Scope } from "@destack/sync";
import { onTestFinished } from "@destack/test";
import { DESKTOP_OBJECTS } from "../server/objects.ts";
import type { Environment } from "@destack/environment";

/** Store a device's local objects of a package in an in-memory database. */
export async function localObjects<const Objects extends Readonly<Record<string, ObjectType>>>(
    objects: Objects,
    environment: Environment,
    id: Identifier<"device"> = Identifier.create("device", environment),
): Promise<DeviceClient<Objects>> {
    // store the objects in memory as the device, on the test's environment
    const database = await connectBunSqlite(":memory:", [], { environment: environment });
    onTestFinished(() => database.close());
    const device = principal.device.reference(Scope.universe.id, id);
    await DeviceReplica.migrate(database, device.id, objects);
    const opened = await DeviceReplica.open({
        environment,
        database,
        objects,
        scope: device.id,
        caller: device,
        device,
        remote: ObjectRemote.local(() => new TypeError("local objects cannot call a server")),
    });
    onTestFinished(() => opened.$close());

    return opened;
}

/** Store a device's windows in an in-memory database, on the test's environment. */
export function desktopObjects(
    environment: Environment,
): Promise<DeviceClient<typeof DESKTOP_OBJECTS>> {
    return localObjects(DESKTOP_OBJECTS, environment);
}
