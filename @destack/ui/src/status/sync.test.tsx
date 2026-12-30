import { principal } from "@destack/access";
import { TestDatabase } from "@destack/db/test";
import { Failure } from "@destack/error";
import { CallError, ObjectConnectionState, type ObjectSync } from "@destack/object";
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

/** The answer of a space that starts. */
const STARTING = new CallError("SERVICE_UNAVAILABLE", {
    reason: "SPACE_UNAVAILABLE",
    domain: "@destack/machine",
    message: "space is unavailable: starting",
    retryAfter: 1000,
});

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
    // fail the home of the notes
    const failure = Failure.http("SERVICE_UNAVAILABLE", "notes are unavailable");
    const shown = await renderStatuses({
        connection: ObjectConnectionState.online,
        pull: { failing: { [SPACE]: { [note.publication]: failure } } },
    });

    // expect the status and its cause
    await expect.poll(shown).toEqual([
        {
            text: "Not up to date",
            icon: "triangle-exclamation-point",
            tone: "warning",
            rows: [{ text: "Could not load new changes", detail: "This comes back by itself." }],
        },
    ]);
});

test("show unsaved changes of a starting space", async () => {
    // wait with a change for a space that starts
    const shown = await renderStatuses({
        connection: ObjectConnectionState.offline(STARTING),
        push: { waiting: { [REFUSED]: 1 }, refusals: [], failing: null },
    });

    await expect
        .poll(shown)
        .toEqual([{ text: "1 change not saved yet", icon: "cloud-off", tone: "warning" }]);
});

test("show a starting space", async () => {
    const shown = await renderStatuses({ connection: ObjectConnectionState.offline(STARTING) });

    await expect.poll(shown).toEqual([{ text: "Starting", progress: "indeterminate" }]);
});

/** Render the statuses of a device in a state of its sync, and read what they show. */
async function renderStatuses(sync: Partial<ObjectSync>): Promise<() => unknown> {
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

    // set the state and render its statuses
    client.$sync.set({ ...client.$sync.value, ...sync });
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

    return (): unknown => JSON.parse(container.querySelector("pre")?.textContent ?? "null");
}
