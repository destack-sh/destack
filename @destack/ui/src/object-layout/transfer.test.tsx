import { none, principal, through } from "@destack/access";
import { TestDatabase } from "@destack/db/test";
import { yieldToEventLoop } from "@destack/environment";
import { present } from "@destack/schema";
import { Scope } from "@destack/sync";
import { expect, onTestFinished, test, vi } from "@destack/test";
import { ActionRegistry, ViewMountContext } from "@destack/view";
import { attachTo, createFrom, ShellContext } from "@destack/view/frame";
import { frameShell, render, testBrowser, testMount, testWorld } from "@destack/view/test";
import { defineObject, field, file, link, orderable, presentable, Transfer } from "@destack/object";
import { ObjectRemote } from "@destack/object/client";
import { DeviceReplica } from "@destack/object/device";
import { argument, plural, t } from "@destack/locale";
import { useObjectLayoutDrop, useObjectLayoutTransfer } from "./transfer.ts";

/** The person at the page. */
const PERSON = principal.user.reference(
    Scope.universe.id,
    "user-01996ab0-0000-7000-8000-000000000003",
);

/** A report with files. */
const report = defineObject({
    name: "report",
    plural: "reports",
    title: t`${plural(argument("count"), { one: "report", other: "reports" })}`,
    scope: [principal.space],
    fields: { title: field.string().labeled(t`title`) },
    attachments: [file.attach({ by: "write" })],
    access: { permissions: { read: none(), write: none() } },
});

/** The report shown. */
const ROW = {
    id: "report-01996ab0-0000-7000-8000-000000000001",
    scope: "space-01996ab0-0000-7000-8000-000000000001",
    title: "Budget",
};

/** Show the report in a row. */
function Reports() {
    useObjectLayoutTransfer({
        object: report,
        rows: () => new Map([[ROW.id, ROW]]),
        selected: () => [],
        reference: (id) => report.reference(ROW.scope, id),
        isMoving: () => false,
    });

    return <p data-item={ROW.id}>{ROW.title}</p>;
}

test("attach files beside a refused one", async () => {
    // refuse the second file
    const actions = new ActionRegistry();
    const names: string[] = [];
    actions.handle(attachTo, {
        run: ({ values }) => {
            if (values.transfer.name === "b.txt") {
                throw new TypeError("'b.txt' is refused");
            }
            names.push(values.transfer.name ?? "none");
        },
    });
    const failures: unknown[] = [];
    vi.spyOn(globalThis, "reportError").mockImplementation((error) => void failures.push(error));
    const told: string[] = [];
    onTestFinished(actions.report(({ kind }) => void told.push(kind)));
    const { container } = render(() => <Reports />, { actions });

    // drop three files on the row
    const files = ["a.txt", "b.txt", "c.txt"].map(
        (name) => new File(["Candles"], name, { type: "text/plain" }),
    );
    const event = new Event("drop", { bubbles: true, cancelable: true });
    const dataTransfer = { files, types: ["Files"], getData: () => "" };
    Object.defineProperty(event, "dataTransfer", { value: dataTransfer });
    present(container.querySelector("[data-item]"), "the row").dispatchEvent(event);
    await expect.poll(() => [names.length, failures.length]).toEqual([2, 1]);

    expect({
        names: names.toSorted((one, other) => one.localeCompare(other)),
        told,
        failures: failures.map(String),
    }).toEqual({
        names: ["a.txt", "c.txt"],
        told: ["failed"],
        failures: ["TypeError: 'b.txt' is refused"],
    });
});

test("count a file as work of the page until attached", async () => {
    // note the order in which the file is attached and the page is done
    const { simulation } = testWorld();
    const order: string[] = [];
    const actions = new ActionRegistry();
    actions.handle(attachTo, { run: () => void order.push("attached") });
    const { container } = render(() => <Reports />, { actions, environment: testBrowser() });

    // drop a file whose text comes later
    const { promise: text, resolve } = Promise.withResolvers<string>();
    const dropped = Object.assign(new File([], "a.txt", { type: "text/plain" }), {
        text: async () => text,
    });
    const event = new Event("drop", { bubbles: true, cancelable: true });
    const dataTransfer = { files: [dropped], types: ["Files"], getData: () => "" };
    Object.defineProperty(event, "dataTransfer", { value: dataTransfer });
    present(container.querySelector("[data-item]"), "the row").dispatchEvent(event);

    // give the page some turns to be done before the text comes
    const done = simulation.idle().then(() => void order.push("done"));
    for (let turn = 0; turn < 10; turn += 1) {
        await yieldToEventLoop();
    }
    resolve("Candles");
    await done;

    expect(order).toEqual(["attached", "done"]);
});

/** A task a person orders. */
const task = defineObject(
    {
        name: "task",
        plural: "tasks",
        title: t`${plural(argument("count"), { one: "task", other: "tasks" })}`,
        scope: [principal.space],
        fields: {
            title: field.string().labeled(t`title`),
            status: field
                .string()
                .labeled(t`status`)
                .default("todo"),
        },
        attachments: [link.attach({ by: "write" })],
        access: {
            permissions: { read: through("scope", "read"), write: through("scope", "write") },
        },
        traits: [presentable({ title: "title" }), orderable({ within: ["status"], move: "write" })],
    },
    (method) => ({ create: method.create({ permission: "write", title: t`New task` }) }),
);

test("move own objects and create one from others", async () => {
    // open the tasks of one space
    const environment = testWorld().simulation.environment("view");
    const storage = await TestDatabase.create(DeviceReplica.tables({ task }), { environment });
    await DeviceReplica.migrate(storage.database, ROW.scope, { task });
    const client = await DeviceReplica.open({
        environment,
        database: storage.database,
        objects: { task },
        scope: ROW.scope,
        caller: PERSON,
        remote: ObjectRemote.unanswered(),
    });
    onTestFinished(async () => {
        await client.$close();
        await storage.close();
    });
    const mount = testMount(null, new Map([[ROW.scope, client]]));

    // write a task, a task of another space and a report as links
    const { shell } = await frameShell("/");
    const foreign = task.reference(
        "space-01996ab0-0000-7000-8000-000000000009",
        "task-01996ab0-0000-7000-8000-000000000003",
    );
    const own = task.reference(ROW.scope, "task-01996ab0-0000-7000-8000-000000000002");
    const other = report.reference(ROW.scope, ROW.id);
    const texts = new Map<string, string>();
    Transfer.write(
        {
            objects: [
                { object: own, title: "Cake" },
                { object: foreign, title: "Flowers" },
                { object: other, title: "Budget" },
            ],
            content: {},
            name: null,
        },
        { setData: (type, text) => void texts.set(type, text) },
        (object) => shell.address(object),
    );

    // record what runs
    const actions = new ActionRegistry();
    const started: unknown[] = [];
    const moved: unknown[] = [];
    vi.spyOn(actions, "start").mockImplementation((action, _element, given) => {
        started.push({ action: action.name, given });
    });

    // land the three in a column
    const Column = () => {
        const drop = useObjectLayoutDrop(task, (objects, { values }) => {
            moved.push({ objects, values });
        });
        drop?.({
            items: [...texts].map(([type, text]) => ({ kind: "text", type, text })),
            values: { status: "started", after: null },
            element: null,
        });

        return null;
    };
    render(
        () => (
            <ViewMountContext value={() => mount}>
                <ShellContext value={shell}>
                    <Column />
                </ShellContext>
            </ViewMountContext>
        ),
        { actions },
    );

    expect(moved).toEqual([{ objects: [own], values: { status: "started", after: null } }]);
    expect(started).toEqual([
        {
            action: createFrom.name,
            given: {
                creation: task.action("create").reference,
                transfer: {
                    objects: [
                        { object: foreign, title: "Flowers" },
                        { object: other, title: "Budget" },
                    ],
                    content: {},
                    name: null,
                },
                values: { status: "started", after: null },
            },
        },
    ]);
});
