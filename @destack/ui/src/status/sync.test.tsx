import { principal } from "@destack/access";
import { t } from "@destack/locale";
import { TestDatabase } from "@destack/db/test";
import { Failure } from "@destack/error";
import { CallError, ObjectConnectionState, ObjectError, type ObjectSync } from "@destack/object";
import { ObjectRemote } from "@destack/object/client";
import { DeviceReplica } from "@destack/object/device";
import { present } from "@destack/schema";
import { Scope } from "@destack/sync";
import { expect, onTestFinished, test, vi } from "@destack/test";
import { ActionRegistry, type JSX, Loading, reload, useActions, useStatuses } from "@destack/view";
import { MountRoot, render, testMount, testWorld } from "@destack/view/test";
import { note } from "../test/wiki.ts";
import { discardChange, retryChange, SyncStatus } from "./sync.tsx";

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

/** Write what the view's statuses show, and give the view's actions. */
function Statuses(properties: { readonly follow: (actions: ActionRegistry) => void }): JSX.Element {
    const statuses = useStatuses();
    properties.follow(useActions());

    return <pre>{JSON.stringify(statuses.entries().map(({ content }) => content))}</pre>;
}

test("show outdated rows", async () => {
    // fail the home of the notes
    const failure = Failure.http("SERVICE_UNAVAILABLE", "notes are unavailable");
    const { shown } = await renderStatuses({
        connection: ObjectConnectionState.online,
        pull: { failing: { [SPACE]: { [note.publication]: failure } } },
    });

    // expect the status and its cause
    await expect.poll(shown).toEqual([
        {
            text: "New changes are delayed",
            icon: "triangle-exclamation-point",
            tone: "warning",
            rows: [{ text: "Not available right now", detail: "Trying again…" }],
        },
    ]);
});

test("show unsaved changes of a starting space", async () => {
    // wait with a change for a space that starts
    const { shown } = await renderStatuses({
        connection: ObjectConnectionState.offline(STARTING),
        push: { waiting: { [REFUSED]: 1 }, refusals: [], failing: null },
    });

    await expect.poll(shown).toEqual([
        {
            text: "Starting",
            progress: "indeterminate",
            rows: [{ text: "1 change to sync", icon: "refresh-cw" }],
        },
    ]);
});

test("show a starting space", async () => {
    const { shown } = await renderStatuses({ connection: ObjectConnectionState.offline(STARTING) });

    await expect.poll(shown).toEqual([
        {
            text: "Starting",
            progress: "indeterminate",
            rows: [{ text: "Everything synced", icon: "check", tone: "success" }],
        },
    ]);
});

test("show a lost connection", async () => {
    // lose the connection with nothing to send
    const { shown } = await renderStatuses({
        connection: ObjectConnectionState.offline(
            CallError.http("SERVICE_UNAVAILABLE", { message: "notes are unavailable" }),
        ),
    });

    await expect.poll(shown).toEqual([
        {
            text: "Offline",
            icon: "cloud-off",
            tone: "warning",
            rows: [{ text: "Everything synced", icon: "check", tone: "success" }],
        },
    ]);
});

test("offer a reload after the device failed", async () => {
    // stop the page's device while a change waits
    const { shown } = await renderStatuses({
        connection: ObjectConnectionState.offline(
            ObjectError.of("DATABASE_UNAVAILABLE", "database 'notes' is unavailable: it failed"),
        ),
        push: { waiting: { [REFUSED]: 1 }, refusals: [], failing: null },
    });

    await expect.poll(shown).toEqual([
        {
            text: "Not available right now",
            icon: "triangle-exclamation-point",
            tone: "warning",
            rows: [
                {
                    text: "Something stopped in your browser.",
                    actions: [{ title: "Reload", action: referenceOf(reload) }],
                },
            ],
        },
    ]);
});

test("say that what a change needs is gone", async () => {
    // refuse a change by a missing target of a package the page does not have
    const error = Failure.of(
        new CallError("NOT_FOUND", {
            reason: "SETTING_NOT_FOUND",
            domain: "@destack/setting",
            message: "setting not found",
        }),
    );
    const refusal = { id: REFUSED, calls: [], error, title: t`New setting`, text: "" };
    const { shown } = await renderStatuses({
        push: { waiting: {}, refusals: [refusal], failing: null },
    });

    // expect the reason in a person's words
    await expect.poll(shown).toEqual([
        {
            text: "New setting",
            icon: "triangle-exclamation-point",
            tone: "danger",
            rows: [{ text: "No longer available", actions: row("New setting", REFUSED).actions }],
        },
    ]);
});

test("discard and retry equal refusals", async () => {
    // refuse three changes alike, and one of another title
    const error = Failure.of(
        new CallError("NOT_FOUND", {
            reason: "OBJECT_NOT_FOUND",
            domain: "@destack/object",
            message: "setting not found",
        }),
    );
    const refusal = (id: string) => ({ id, calls: [], error, title: t`New setting`, text: "" });
    const refusals = [
        refusal(REFUSED),
        refusal("019f7480-0000-7000-8000-000000000002"),
        { ...refusal("019f7480-0000-7000-8000-000000000003"), title: t`New note` },
        refusal("019f7480-0000-7000-8000-000000000004"),
    ];
    const { shown, client, actions } = await renderStatuses({
        push: { waiting: {}, refusals, failing: null },
    });
    await expect.poll(shown).toEqual([
        {
            text: "4 changes not saved",
            icon: "triangle-exclamation-point",
            tone: "danger",
            rows: [
                row("New setting", REFUSED, "×3"),
                row("New note", "019f7480-0000-7000-8000-000000000003"),
            ],
        },
    ]);

    // run both actions of the row, by its first change
    const dismiss = vi.spyOn(client, "$dismiss").mockResolvedValue();
    const retry = vi.spyOn(client, "$retry").mockResolvedValue();
    await actions().run(retryChange, null, { id: REFUSED });
    await actions().run(discardChange, null, { id: REFUSED });

    // expect the three alike in order, and the other one untouched
    const alike = [refusals[0], refusals[1], refusals[3]].map((each) => [each?.id]);
    expect({ retried: retry.mock.calls, dismissed: dismiss.mock.calls }).toEqual({
        retried: alike,
        dismissed: alike,
    });
});

/** Describe the row of a refused setting or note. */
function row(text: string, id: string, meta?: string) {
    return {
        text,
        ...(meta === undefined ? {} : { meta }),
        detail: "Deleted, or no longer shared with you.",
        actions: [
            { title: "Try again", action: referenceOf(retryChange), input: { id } },
            {
                title: "Discard",
                action: referenceOf(discardChange),
                input: { id },
                isDestructive: true,
            },
        ],
    };
}

/** Refer to an action as a status writes it. */
function referenceOf({
    package: { id: packageId },
    name,
}: Pick<typeof discardChange, "package" | "name">) {
    return { packageId, name };
}

/** Render the statuses of a device in a state of its sync, with its device and its actions. */
async function renderStatuses(sync: Partial<ObjectSync>) {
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
    const mount = { ...testMount(null, new Map([[SPACE, client]])), consent: () => false };
    let registry: ActionRegistry | undefined;
    const { container } = render(
        () => (
            <MountRoot mount={mount}>
                <Loading fallback={null}>
                    <SyncStatus />
                    <Statuses follow={(actions) => (registry = actions)} />
                </Loading>
            </MountRoot>
        ),
        { environment: tab },
    );

    return {
        client,
        actions: () => present(registry, "the view's actions"),
        shown: (): unknown => JSON.parse(container.querySelector("pre")?.textContent ?? "null"),
    };
}
