import { accessGrant, Grant, principal } from "@destack/access";
import { LAG_MILLISECONDS } from "@destack/access/authorizer";
import { OWNER_EMAIL } from "../computer/test/index.ts";
import { connectBunSqlite } from "@destack/db/sqlite/host";
import { Installation } from "@destack/installation/object";
import { DeviceReplica } from "@destack/object/device";
import objectPackage from "@destack/object/package";
import { present } from "@destack/schema";
import { Scope } from "@destack/sync";
import { TaskGroup } from "@destack/environment";
import { expect, onTestFinished, refusal, test } from "@destack/test";
import { DeviceRequest } from "@destack/view/browser/request";
import {
    note,
    tasksPackage,
    FRAME,
    header,
    callAs,
    connectPage,
    connectTasks,
    TestVisit,
    originOf,
} from "./test/origin.ts";

/** Open Home beside notes, whose grant its person ends and gives again. */
async function openGrant() {
    // open Home in the owner's browser
    const { opened } = await connectTasks(tasksPackage);
    const { computer, spaceId } = opened;
    const { owner, simulation } = computer.world;
    const { database, machine } = await computer.machine.space(spaceId);
    const visit = await TestVisit.open(opened, OWNER_EMAIL);
    const page = connectPage(opened, { origin: visit.origin, fetch: visit.fetch }, spaceId);
    const { id } = present(
        await Installation.find(database, spaceId, "notes", "launchable"),
        "notes",
    );

    // act as notes under a session the page exchanges
    const network = { fetch: visit.fetch };
    const exchange = () =>
        DeviceRequest.exchange({ root: visit.origin, session: null }, id, { network });
    const titles = async (session: string) =>
        (await callAs(page, session).list(note)).map((row) => row["title"]);

    // read the grant at the space
    const grants = owner.client(objectPackage).grant;
    const delegate = principal.installation.reference(spaceId, id);
    const delegator = principal.user.reference(Scope.universe.id, owner.id);
    const read = () =>
        Grant.find(database.snapshot(), { delegator, delegate }, machine.clock.now());
    const { permissions } = present(await read(), "the grant of notes");

    // wait until the space has a grant or none
    const waiting = new AbortController();
    onTestFinished(() => waiting.abort());
    const follow = (isGranted: boolean) =>
        simulation.wait(
            database.log.waitUntil(
                async () => ((await read()) !== undefined) === isGranted,
                waiting.signal,
                { tables: [accessGrant] },
            ),
        );

    return {
        opened,
        visit,
        page,
        exchange,
        titles,
        read,
        follow,
        /** Give notes some of what it had. */
        grant: (count = permissions.length) =>
            grants.merge({
                scope: owner.id,
                delegate,
                permissions: permissions.slice(0, count),
            }),
        /** End the grant, and wait until the space has none. */
        revoke: async () => {
            const { id: ended } = present(await read(), "the grant of notes");
            await grants.revoke({ scope: owner.id, id: ended });
            await follow(false);
        },
    };
}

test("follow the grant of an app mounted in Home over one session", async () => {
    // exchange a session for notes, then end its grant
    const { page, exchange, titles, read, follow, grant, revoke } = await openGrant();
    const session = await exchange();
    const first = await read();
    const granted = await titles(session);
    await revoke();
    const revoked = await refusal(titles(session));
    const ungranted = await refusal(exchange());

    // grant reading alone, as before an update that needs more
    await grant(1);
    await follow(true);
    const second = await read();
    const created = await refusal(
        callAs(page, session).run(note, "create", { slug: "bread", title: "Bread" }),
    );

    expect({
        granted,
        revoked: revoked.slice(0, 2),
        ungranted: ungranted.slice(0, 2),
        isAnother: second?.id !== first?.id,
        regranted: await titles(session),
        exchanged: await titles(await exchange()),
        created: created.slice(0, 2),
    }).toEqual({
        granted: ["Groceries"],
        revoked: ["FORBIDDEN", "VIEW_GRANT_DENIED"],
        ungranted: ["FORBIDDEN", "VIEW_GRANT_DENIED"],
        isAnother: true,
        regranted: ["Groceries"],
        exchanged: ["Groceries"],
        created: ["FORBIDDEN", "GRANT_DENIED"],
    });
});

test("call as an app right after its person allows it", async () => {
    // end the grant of notes, then allow it at the issuer's page
    const { opened, visit, exchange, titles, revoke } = await openGrant();
    await revoke();
    const refused = await refusal(exchange());
    const origin = await originOf(opened, "notes");
    const framed = await visit.fetch(new Request(`${origin}/`, { headers: FRAME }));
    await visit.navigate(header(framed, "location"));

    // mount it at once
    const listed = await titles(await exchange());
    expect({ refused: refused.slice(0, 2), listed }).toEqual({
        refused: ["FORBIDDEN", "VIEW_GRANT_DENIED"],
        listed: ["Groceries"],
    });
});

test("act under a grant that the space has yet to receive", async () => {
    // end the grant of notes, and give one while the computer is cut off
    const { opened, exchange, titles, read, follow, grant, revoke } = await openGrant();
    const { computer } = opened;
    const { network } = computer.world.simulation;
    const session = await exchange();
    await revoke();
    network.isolate(computer.node);
    await grant();
    await computer.world.simulation.sleep(LAG_MILLISECONDS);
    const unreachable = await refusal(titles(session));

    // list the notes before the grant arrives
    network.rejoin(computer.node);
    const before = await read();
    const listed = await titles(session);

    // refuse at once after it ends, although the token that found it lives on
    await follow(true);
    await revoke();
    const revoked = await refusal(titles(session));
    computer.takeRefusals();
    expect({
        unreachable: unreachable[0],
        before,
        listed,
        revoked: revoked.slice(0, 2),
    }).toEqual({
        unreachable: "SERVICE_UNAVAILABLE",
        before: undefined,
        listed: ["Groceries"],
        revoked: ["FORBIDDEN", "VIEW_GRANT_DENIED"],
    });
});

test("queue an app's change while the space cannot read its grant", async () => {
    // end the grant of notes, and give one while the computer is cut off
    const { opened, page, exchange, titles, grant, revoke } = await openGrant();
    const { computer, spaceId } = opened;
    const { owner, simulation } = computer.world;
    const session = await exchange();
    await revoke();
    simulation.network.isolate(computer.node);
    await grant();
    await simulation.sleep(LAG_MILLISECONDS);

    // open the page's device, which pushes its changes as notes
    const { environment } = computer.device;
    const database = await connectBunSqlite(":memory:", DeviceReplica.tables({ note }), {
        environment,
    });
    await DeviceReplica.migrate(database, spaceId, { note });
    const client = await DeviceReplica.open({
        environment,
        database,
        objects: { note },
        scope: spaceId,
        caller: principal.user.reference(Scope.universe.id, owner.id),
        remote: callAs(page, session),
    });
    const loops = new TaskGroup();
    onTestFinished(() => loops.close());
    loops.run((signal) => client.$push(signal));

    // create a note, which waits while the computer is cut off
    let status = "waiting";
    const created = client.note.create({ slug: "bread", title: "Bread" });
    created.then(
        () => (status = "done"),
        () => (status = "refused"),
    );
    await created.predicted;
    await simulation.sleep(LAG_MILLISECONDS);
    const during = status;

    // connect it again, which sends the change
    simulation.network.rejoin(computer.node);
    await simulation.wait(created);
    const failures = computer.world.telemetry.take().map(({ message }) => message);
    expect({ during, failures: new Set(failures), titles: new Set(await titles(session)) }).toEqual(
        {
            during: "waiting",
            failures: new Set(["fetch failed: home cannot reach universe"]),
            titles: new Set(["Bread", "Groceries"]),
        },
    );
});
