import { principal } from "@destack/access";
import { t } from "@destack/locale";
import { PackageVersion } from "@destack/package";
import { schema } from "@destack/schema";
import { account } from "@destack/account/object";
import { discovery } from "@destack/object/client";
import { expect, test } from "@destack/test";
import { defineView } from "../declare/view.ts";
import { DeviceRole } from "./request.ts";

/** The notes package whose view the device serves. */
const notes = PackageVersion.parse({
    id: "package-01996ab0-0000-7000-8000-0000000000f1",
    name: "@example/notes",
    version: "2026.9.0",
});

/** The notes view, opening no object types of its own. */
const view = defineView(
    { name: "notes", title: t`Notes`, component: () => Promise.reject(new Error("unloaded")) },
    { package: notes },
);

test("store the person's profile and the types every scope opens", () => {
    // list the stored types without a device, then on the person's device
    const device = principal.device.reference(
        "universe",
        schema.identifier("device").parse("device-01996ab0-0000-7000-8000-0000000000f3"),
    );

    // expect the profile and device settings only on the person's device
    expect({
        visitor: typeNames(DeviceRole.objects(view.objects, DeviceRole.played(undefined))),
        person: typeNames(DeviceRole.objects(view.objects, DeviceRole.played(device))),
    }).toEqual({
        visitor: ["relationship", "setting", "layout", "property"],
        person: ["setting", "user", "device-setting", "relationship", "layout", "property"],
    });
});

test("open every shared type a view reads in the universe", () => {
    // read the accounts owning spaces, and a device's own discoveries
    const owners = defineView(
        {
            name: "owners",
            title: t`Owners`,
            objects: [account, discovery],
            component: () => Promise.reject(new Error("unloaded")),
        },
        { package: notes },
    );

    // expect the account in the universe, the discoveries in neither
    expect({
        universe: typeNames(DeviceRole.objects(owners.objects, ["universe"])),
        space: typeNames(DeviceRole.objects(owners.objects, ["space"])),
    }).toEqual({
        universe: ["account", "relationship", "setting"],
        space: ["relationship", "setting", "layout", "property"],
    });
});

/** Read the names of some stored object types. */
function typeNames(stored: ReturnType<typeof DeviceRole.objects>): string[] {
    return Object.values(stored).map((type) => type.name);
}
