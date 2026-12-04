import { setting } from "@destack/setting/object";
import { installation, InstallationWait } from "@destack/installation/object";
import type { ObjectType } from "@destack/object";
import type { PlanWait } from "@destack/object/server";
import { channel, packageObject } from "@destack/registry/object";
import type { InstallationOptions } from "./installation.ts";
import { InstallationError } from "@destack/installation/error";

/** List the object types an installation may wait for, which its controller watches. */
export function waitedTypes(options: Pick<InstallationOptions, "binder" | "space">): ObjectType[] {
    // take settings, installations, bound types, packages and their channels
    const waited = [setting, installation, ...options.binder.targets(), packageObject, channel];

    return waited.filter(
        (object, index) => waited.findIndex((each) => each.same(object)) === index,
    );
}

/** Record the row a plan waits for as its installation's wait. */
export function planWait(
    wait: PlanWait,
    options: Pick<InstallationOptions, "binder" | "space">,
): InstallationWait {
    // refuse a type the controller does not watch here, which would never wake the installation
    if (!waitedTypes(options).some((object) => object.same(wait.object))) {
        throw InstallationError.of(
            "DEPENDENCY_BLOCKED",
            `cannot apply the stack: waits for a ${wait.object.name}, which this machine does not watch`,
        );
    }

    return InstallationWait.of(wait.object, wait.condition);
}
