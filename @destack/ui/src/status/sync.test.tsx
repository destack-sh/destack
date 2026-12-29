import { principal } from "@destack/access";
import { TestDatabase } from "@destack/db/test";
import { Failure } from "@destack/error";
import { ObjectConnectionState } from "@destack/object";
import { ObjectRemote } from "@destack/object/client";
import { DeviceReplica } from "@destack/object/device";
import { Scope } from "@destack/sync";
import { expect, onTestFinished, test } from "@destack/test";
import { ActionRegistry, type JSX, Loading, useStatuses } from "@destack/view";
import { MountRoot, render, testMount, testWorld } from "@destack/view/test";
import { note } from "../test/wiki.ts";
import { discardChange, SyncStatus } from "./sync.tsx";

/** A refused change's mutation id. */
const REFUSED = "019f7480-0000-7000-8000-000000000001";

/** The space of the notes. */
const SPACE = "space-01996ab0-0000-7000-8000-00000000f002";

/** The person at the page. */
const PERSON = principal.user.reference(
    Scope.universe.id,
    "user-01996ab0-0000-7000-8000-000000000003",
);

test("offer dismiss only with the refusal a row gives", async () => {
    // handle dismissing on the page, as the sync status does
    const actions = new ActionRegistry();
    const dismissed: string[] = [];
    actions.handle(discardChange, { run: ({ values: { id } }) => void dismissed.push(id) });

    // list the page's actions, then run dismiss as a row does
    const listed = actions.actions(null).map(({ name }) => name);
    await actions.run(discardChange, null, { id: REFUSED });

    // expect nothing to dismiss on the page itself, and the row's refusal dismissed
    expect({ listed, dismissed }).toEqual({ listed: [], dismissed: [REFUSED] });
});

/** Write what the view's statuses show. */
function Statuses(): JSX.Element {
    const statuses = useStatuses();

    return <pre>{JSON.stringify(statuses.entries().map(({ content }) => content))}</pre>;
}

test("show outdated rows", async () => {
    // open a space's notes on a device
    const { simulation, tab } = testWorld();
    const environment = simulation.environment("view");
    const storage = await TestDatabase.create(DeviceReplica.tables({ note }), { environment });
    await DeviceReplica.migrate(storage.database, SPACE, { note });
    const client = await DeviceReplica.open({
        environment,
        database: storage.database,
        objects: { note },
        scope: SPACE,
        caller: PERSON,
        remote: ObjectRemote.unanswered(),
    });
    onTestFinished(async () => {
        await client.$close();
        await storage.close();
    });

    // fail its home
    const failure = Failure.http("SERVICE_UNAVAILABLE", "notes are unavailable");
    client.$sync.set({
        ...client.$sync.value,
        connection: ObjectConnectionState.online,
        pull: { failing: { [SPACE]: { [note.publication]: failure } } },
    });
    const { container } = render(
        () => (
            <MountRoot mount={testMount(null, new Map([[SPACE, client]]))}>
                <Loading fallback={null}>
                    <SyncStatus />
                    <Statuses />
                </Loading>
            </MountRoot>
        ),
        { environment: tab },
    );

    // expect the status and its cause
    const shown = (): unknown => JSON.parse(container.querySelector("pre")?.textContent ?? "null");
    await expect.poll(shown).toEqual([
        {
            text: "Not up to date",
            icon: "triangle-exclamation-point",
            tone: "warning",
            rows: [{ text: "Could not load new changes", detail: "This comes back by itself." }],
        },
    ]);
});
