import { principal, through } from "@destack/access";
import { t } from "@destack/locale";
import { PackageVersion, SessionToken } from "@destack/package";
import { schema } from "@destack/schema";
import { account } from "@destack/account/object";
import { defineObject, device, field } from "@destack/object";
import { discovery } from "@destack/object/client";
import { expect, refusal, test } from "@destack/test";
import { testSimulation } from "@destack/test/world";
import { defineView } from "../declare/view.ts";
import { DeviceRequest, DeviceRole } from "./request.ts";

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

test("exchange the page's session for a mounted app's", async () => {
    // answer the first exchange, and refuse the next
    await using simulation = testSimulation();
    const requests: unknown[] = [];
    const denial = {
        code: "FORBIDDEN",
        reason: "VIEW_GRANT_DENIED",
        domain: "@destack/machine",
        message: "view of 'mail' is forbidden: its person has not granted it",
    };
    simulation.network.server("machine").http({
        hostname: "ada.destack.space",
        port: 443,
        fetch: async (request) => {
            const { pathname } = new URL(request.url);
            const form = Object.fromEntries(new URLSearchParams(await request.text()));
            requests.push([pathname, request.headers.get("authorization"), form]);

            return requests.length === 1
                ? Response.json(SessionToken.of("session-of-mail", 60))
                : Response.json(denial, { status: 403 });
        },
    });

    // exchange twice as the page
    const page = { root: "https://ada.destack.space", session: "session-of-home" };
    const exchange = () =>
        DeviceRequest.exchange(page, "installation-1", simulation.environment("page"));
    const session = await exchange();
    const refused = await refusal(exchange());

    // expect the app's session, then the refusal alone
    const form = {
        grant_type: "urn:ietf:params:oauth:grant-type:token-exchange",
        audience: "installation-1",
    };
    const sent = ["/.destack/token", "Bearer session-of-home", form];
    expect({ session, refused, requests }).toEqual({
        session: "session-of-mail",
        refused: ["FORBIDDEN", "VIEW_GRANT_DENIED", denial.message],
        requests: [sent, sent],
    });
});

test("store the person's profile and the types every scope opens", () => {
    // list the stored types without a device, then on the person's device
    const laptop = principal.device.reference(
        "universe",
        schema.identifier("device").parse("device-01996ab0-0000-7000-8000-0000000000f3"),
    );

    // expect the profile and device settings only on the person's device
    expect({
        visitor: typeNames(DeviceRole.objects(view.objects, DeviceRole.played(undefined))),
        person: typeNames(DeviceRole.objects(view.objects, DeviceRole.played(laptop))),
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

test("store an app's local types on the person's device", () => {
    // declare a type that lives on the device alone
    const sketch = defineObject({
        name: "sketch",
        plural: "sketches",
        title: t`Sketch`,
        scope: device,
        storage: "local",
        fields: { value: field.string() },
        access: {
            permissions: { read: through("device", "use"), write: through("device", "use") },
        },
    });

    // expect it in the device's part alone
    expect(
        DeviceRole.played(undefined)
            .concat("device")
            .map((role) => [role, typeNames(DeviceRole.objects([sketch], [role]))]),
    ).toEqual([
        ["account", ["relationship"]],
        ["space", ["relationship", "setting", "layout", "property"]],
        ["universe", ["relationship", "setting"]],
        ["device", ["device-setting", "sketch"]],
    ]);
});
