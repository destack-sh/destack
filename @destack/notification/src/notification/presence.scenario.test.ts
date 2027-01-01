import { Role } from "@destack/access";
import { devicePlace } from "@destack/account/object";
import installationPackage from "@destack/installation/package";
import { installation } from "@destack/installation/object";
import { presence, relationship } from "@destack/object";
import objectPackage from "@destack/object/package";
import type { TestCaller } from "@destack/object/test";
import { present } from "@destack/schema";
import { expect, test } from "@destack/test";
import notificationPackage from "../package.ts";
import { document, remark } from "../test/notes.ts";
import { TestNotification } from "../test/notification.ts";

test("alert on the device in use first", async () => {
    await using fixture = await TestNotification.open();

    // share a document with bob, who has a desktop and a phone
    const plan = await fixture.call(
        "alice",
        document.call("create", { ...fixture.scope, title: "Launch plan", body: [] }),
    );
    await fixture.call(
        "alice",
        relationship.call("create", {
            object: document.reference(fixture.scope.spaceId, plan.id),
            role: Role.VIEWER,
            subject: fixture.subject("bob"),
        }),
    );
    await fixture.browser("bob", "/bob");
    await fixture.simulation.idle();

    // show bob at the desktop, on an installation of his home
    const { space: home, caller } = await fixture.home("bob");
    const installed = await caller
        .client(installationPackage)
        .installation.findFirst({ scope: home.id, where: { packageId: notificationPackage.id } });
    const parent = installation.reference(
        home.id,
        present(installed, "the notifications of bob's home").id,
    );
    const connection = caller.connect(objectPackage);
    const show = (status: "viewing" | "idle") =>
        connection.run(presence, "set", {
            ...presence.in(home.id),
            writerId: "desktop",
            parent,
            status,
            place: { [devicePlace.key]: fixture.client("bob") },
        });
    await show("viewing");

    // show the presence to bob alone
    const rows = async (reader: TestCaller) =>
        (await reader.call(presence.call("list", presence.in(home.id)))).items;
    expect({
        bob: (await rows(caller)).map(({ place }) => place),
        alice: await rows(home.person(fixture.people.alice)),
    }).toEqual({ bob: [{ [devicePlace.key]: fixture.client("bob") }], alice: [] });

    // mention bob, and read the channels alerted at once and 30 seconds later
    await fixture.call(
        "alice",
        remark(fixture.scope, plan.id, ", a question", [fixture.subject("bob")]),
    );
    const occurredAt = fixture.clock.now();
    const alerted = async () => {
        const entries = (await fixture.inbox("bob")).entries;
        const mentioned = present(
            entries.find((entry) => entry.notice.name === "mention"),
            "bob's mention",
        );
        const messages = await fixture.messages("bob", mentioned.notification.id);

        return messages.map((row) => row.to.channel);
    };
    await fixture.reach(occurredAt + 20_000);
    const first = await alerted();

    // close the desktop, and alert the phone all the same
    connection.close("the desktop quit");
    await fixture.reach(occurredAt + 40_000);
    expect([first, await alerted()]).toEqual([["desktop"], ["desktop", "push"]]);
});
