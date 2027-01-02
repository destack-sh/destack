import { argument, plural, t } from "@destack/locale";
import { none, principal, relation, through } from "@destack/access";
import { TestDatabase } from "@destack/db/test";
import {
    type Choice,
    defineAction,
    defineObject,
    field,
    nested,
    ObjectError,
    presentable,
} from "@destack/object";
import { ObjectRemote } from "@destack/object/client";
import { DeviceReplica } from "@destack/object/device";
import { Scope } from "@destack/sync";
import { JsonValue, schema, TimeZone } from "@destack/schema";
import { expect, onTestFinished, test, vi } from "@destack/test";
import { type JsonObject, present } from "@destack/schema";
import { Button } from "../button/index.ts";
import {
    ActionHost,
    ActionRegistry,
    createMemo,
    createRoot,
    createSignal,
    flush,
    handle,
    onCleanup,
    Show,
    useActions,
} from "@destack/view";
import { MountRoot, render, stubPopovers, testMount, testWorld, wait } from "@destack/view/test";
import { Toaster } from "../toast/index.ts";
import { DropdownMenu, DropdownMenuContent, DropdownMenuTrigger } from "../dropdown-menu/index.ts";
import { ActionButton, ActionDialog, ActionSelect, MenuAction } from "./index.ts";

/** Archive the note. */
const archive = defineAction({
    name: "archive",
    title: t`Archive`,
    icon: "circle",
    keybinding: "mod+e",
});

/** Share the note with a person. */
const share = defineAction({
    name: "share",
    title: t`Share`,
    icon: "circle",
    input: { person: field.string(schema.string()).labeled(t`person`) },
});

/** Rename the note, and pick its color. */
const rename = defineAction({
    name: "rename",
    title: t`Rename`,
    icon: "circle",
    input: {
        title: field.string(schema.string()).labeled(t`title`),
        color: field.enum(["red", "blue"]).labeled(t`color`),
        isShared: field.boolean().labeled(t`shared`),
    },
});

/** Draw a note's buttons and the dialog that asks, recording what runs. */
function drawNote() {
    stubPopovers();
    const ran: unknown[] = [];
    const actions = new ActionRegistry();
    const { container } = render(
        () => {
            onCleanup(actions.handle(archive, { run: () => void ran.push("archive") }));
            onCleanup(
                actions.handle(share, {
                    choices: () => ["Ada", "Grace"].map((name) => ({ value: name, title: name })),
                    run: ({ values }) => void ran.push(values),
                }),
            );
            onCleanup(actions.handle(rename, { run: ({ values }) => void ran.push(values) }));

            return (
                <>
                    <ActionButton action={archive} />
                    <ActionButton action={share} />
                    <ActionButton action={share} given={{ person: "Grace" }}>
                        Share with Grace
                    </ActionButton>
                    <ActionButton action={rename} />
                    <ActionDialog />
                </>
            );
        },
        { actions },
    );
    flush();

    return { container, ran };
}

/** Wait for a question to show or close. */
async function settle(): Promise<void> {
    await wait(0);
    flush();
}

/** Read the titles of the open dialogs. */
function openTitles(): (string | null | undefined)[] {
    return [...document.querySelectorAll("dialog[open]")].map(
        (dialog) => dialog.querySelector("h2")?.textContent,
    );
}

/** Press the button with a title, and wait for what it asks. */
async function pressButton(container: HTMLElement, title: string): Promise<void> {
    await wait(0);
    [...container.querySelectorAll("button")].find((each) => each.textContent === title)?.click();
    await wait(0);
    flush();
}

test("run an action from a button that renders late", async () => {
    // show the button while the page still reads the person's shortcuts
    const ran: string[] = [];
    const shortcuts = Promise.withResolvers<Record<string, never>>();
    const [isShown, setShown] = createSignal(false);
    const read = createRoot(() => createMemo(() => (isShown() ? shortcuts.promise : {})));
    const { container } = render(
        () => (
            <div ref={handle(archive, { isOn: () => false, run: () => void ran.push("archive") })}>
                <Show when={isShown()}>
                    <ActionButton action={archive} />
                </Show>
            </div>
        ),
        { actions: new ActionRegistry({ shortcuts: read }) },
    );
    flush();
    setShown(true);
    flush();
    await wait(0);
    shortcuts.resolve({});
    await wait(0);
    flush();

    // press it
    const button = present(container.querySelector("button"), "the button");
    const pressed = button.getAttribute("aria-pressed");
    button.click();
    await wait(0);

    expect({ pressed, ran }).toEqual({ pressed: "false", ran: ["archive"] });
});

test("run an action where its button gives the values", async () => {
    // share by a handler of the button, the person last in the page's own
    const ran: string[] = [];
    const actions = new ActionRegistry();
    const { container } = render(
        () => {
            onCleanup(actions.handle(share, { run: () => void ran.push("page") }));

            return (
                <ActionButton
                    ref={handle(share, { run: () => void ran.push("button") })}
                    action={share}
                    given={{ person: "Grace" }}
                />
            );
        },
        { actions },
    );
    flush();
    await pressButton(container, "Share");

    expect(ran).toEqual(["button"]);
});

test("run an action from its button", async () => {
    // press the two buttons that need nothing more
    const { container, ran } = drawNote();
    const [first] = container.querySelectorAll("button");
    await pressButton(container, "Archive");
    await pressButton(container, "Share with Grace");

    expect({ keys: first?.getAttribute("aria-keyshortcuts"), ran }).toEqual({
        keys: "Control+E",
        ran: ["archive", { person: "Grace" }],
    });
});

test("spin while its action runs", async () => {
    // share with a person whom the button asks for, and end the run later
    stubPopovers();
    const ran: unknown[] = [];
    const end = Promise.withResolvers<void>();
    const actions = new ActionRegistry();
    const { container } = render(
        () => {
            onCleanup(
                actions.handle(share, {
                    choices: () => [{ value: "Ada", title: "Ada" }],
                    run: async ({ values }) => {
                        ran.push(values);
                        await end.promise;
                    },
                }),
            );

            return (
                <>
                    <ActionButton action={share} />
                    <ActionButton action={share} given={{ person: "Grace" }} />
                    <ActionDialog />
                </>
            );
        },
        { actions },
    );
    flush();
    const read = () =>
        [...container.querySelectorAll("button")].map((each) => each.getAttribute("aria-busy"));
    await pressButton(container, "Share");
    const asking = read();

    // choose the person, then press the button again
    document.querySelector<HTMLElement>("[role=menuitemradio]")?.click();
    await settle();
    const running = read();
    await pressButton(container, "Share");
    end.resolve();
    await settle();

    expect({ asking, running, settled: read(), ran }).toEqual({
        asking: [null, null],
        running: ["true", null],
        settled: [null, null],
        ran: [{ person: "Ada" }],
    });
});

test("choose the last remaining input", async () => {
    // share, and pick the second person from the menu beside the button
    const { container, ran } = drawNote();
    await pressButton(container, "Share");
    await wait(0);
    flush();
    const items = [...document.querySelectorAll<HTMLElement>("[role=menuitemradio]")];
    const titles = items.map((item) => item.textContent);
    items[1]?.click();
    await wait(0);

    expect({ titles, ran }).toEqual({ titles: ["Ada", "Grace"], ran: [{ person: "Grace" }] });
});

test("ask several inputs by form", async () => {
    // submit without values, then give the title and the color, which shows as a select
    const { container, ran } = drawNote();
    await pressButton(container, "Rename");
    const form = present(document.querySelector("form"), "the form");
    const submit = present(form.querySelector<HTMLButtonElement>("button[type=submit]"), "submit");
    const problems = () =>
        [...form.querySelectorAll("[role=alert]")].map((alert) => alert.textContent);
    submit.click();
    flush();
    const before = problems();
    const title = present(form.querySelector("input"), "the title");
    const color = present(form.querySelector("select"), "the color");
    const blue = present(
        [...color.options].find((option) => option.textContent.trim() === "blue"),
        "the color blue",
    );
    title.value = "Lisbon";
    title.dispatchEvent(new Event("input", { bubbles: true }));
    flush();
    submit.click();
    flush();
    const between = problems();
    color.value = blue.value;
    color.dispatchEvent(new Event("change", { bubbles: true }));
    flush();
    submit.click();
    await wait(0);

    expect({ before, between, ran }).toEqual({
        // ask for both at once, then for the color
        before: ["Enter a value", "Choose an option"],
        between: ["Choose an option"],
        ran: [{ title: "Lisbon", color: "blue", isShared: false }],
    });
});

/** A project notes start in. */
const project = defineObject({
    name: "project",
    plural: "projects",
    title: t`${plural(argument("count"), { one: "project", other: "projects" })}`,
    scope: Scope.universe.id,
    fields: { name: field.string(schema.string()).labeled(t`name`) },
});

/** A note, with a title, a stage, a due date, a project and two switches. */
const note = defineObject(
    {
        name: "note",
        plural: "notes",
        title: t`${plural(argument("count"), { one: "note", other: "notes" })}`,
        scope: Scope.universe.id,
        fields: {
            title: field.string(schema.string()).labeled(t`title`),
            stage: field
                .enum(["idea", "draft"])
                .default("idea")
                .labeled(t`stage`),
            dueOn: field
                .date()
                .optional()
                .labeled(t`due`),
            project: field
                .reference(project, { delete: "keep" })
                .optional()
                .labeled(t`project`),
            isPinned: field
                .boolean()
                .default(false)
                .labeled(t`pinned`),
            isPrivate: field
                .boolean()
                .default(false)
                .labeled(t`private`),
        },
        access: { permissions: { create: none() } },
    },
    (method) => ({
        create: method.create({
            fields: ["title", "stage", "dueOn", "project", "isPinned", "isPrivate"],
            title: t`New note`,
        }),
    }),
);

test("create from a title and chips", async () => {
    // start a note, and run what the person creates
    stubPopovers();
    const ran: unknown[] = [];
    const create = note.action("create");
    const actions = new ActionRegistry();
    attachUnreachable(actions);
    render(
        () => {
            onCleanup(actions.handle(create, { run: ({ values }) => void ran.push(values) }));

            return (
                <>
                    <ActionButton action={create} />
                    <ActionDialog />
                </>
            );
        },
        { actions },
    );
    flush();
    document.querySelector<HTMLButtonElement>("[data-action='note.create']")?.click();
    await wait(0);
    flush();

    // read the form, create without a title, then type it and create
    const form = document.querySelector("form");
    const chips = [
        ...(form?.querySelectorAll<HTMLElement>("[data-slot=action-chips] button") ?? []),
    ];
    const heading = form?.querySelector<HTMLInputElement>("input[type=text]");
    const submit = form?.querySelector<HTMLButtonElement>("button[type=submit]");
    submit?.click();
    flush();
    const before = [...(form?.querySelectorAll("[role=alert]") ?? [])].map(
        (alert) => alert.textContent,
    );
    const switches = () =>
        [...(form?.querySelectorAll("[data-slot=field]:has([role=switch])") ?? [])].map(
            (each) => each.textContent,
        );
    const hidden = switches();

    // show a field from the menu
    chips.at(-1)?.click();
    await wait(0);
    flush();
    const items = [...document.querySelectorAll<HTMLElement>("[role=menuitem]")];
    items.find((each) => each.textContent === "Pinned")?.click();
    await wait(0);
    flush();
    const shown = switches();
    if (heading === null || heading === undefined) {
        throw new TypeError("the form has no title");
    }
    heading.value = "Plan";
    heading.dispatchEvent(new Event("input", { bubbles: true }));
    flush();
    submit?.click();
    await wait(0);

    expect({
        placeholder: heading.placeholder,
        chips: chips.map((chip) => chip.getAttribute("aria-label") ?? chip.textContent),
        items: items.map((item) => item.textContent),
        hidden,
        shown,
        before,
        ran,
    }).toEqual({
        placeholder: "Title",
        // show the stage's default, and the others by their labels
        chips: ["idea", "Due", "Project", "More"],
        items: ["Pinned", "Private"],
        hidden: [],
        shown: ["Pinned"],
        before: ["Enter a value"],
        ran: [{ title: "Plan" }],
    });
});

test("retain a form once the page ends", async () => {
    // type a note's title, then submit it as a later page has the device
    stubPopovers();
    const ran: unknown[] = [];
    const create = note.action("create");
    const actions = new ActionRegistry();
    attachUnreachable(actions);
    const [isEnded, setEnded] = createSignal(false);
    vi.spyOn(actions, "isEnded").mockImplementation(isEnded);
    render(
        () => {
            onCleanup(actions.handle(create, { run: ({ values }) => void ran.push(values) }));

            return <ActionDialog />;
        },
        { actions },
    );
    void actions.run(create, null);
    await settle();
    const title = present(document.querySelector<HTMLInputElement>("form input"), "the title");
    title.value = "Plan";
    title.dispatchEvent(new Event("input", { bubbles: true }));
    setEnded(true);
    flush();
    const button = document.querySelector<HTMLButtonElement>("form button[type=submit]");
    button?.click();
    await settle();

    expect({
        isOpen: title.isConnected,
        isReadonly: title.readOnly,
        isSubmittable: button?.disabled === false,
        title: title.value,
        ran,
    }).toEqual({ isOpen: true, isReadonly: true, isSubmittable: false, title: "Plan", ran: [] });
});

/** Plan a day for something. */
const book = defineAction({
    name: "plan",
    title: t`Plan`,
    icon: "calendar",
    input: { day: field.date().labeled(t`day`) },
});

test("pick the one day left on a calendar beside the button", async () => {
    // press the button, and run what the person picks
    stubPopovers();
    const ran: unknown[] = [];
    const actions = new ActionRegistry();
    render(
        () => {
            onCleanup(actions.handle(book, { run: ({ values }) => void ran.push(values) }));

            return (
                <>
                    <ActionButton action={book} />
                    <ActionDialog />
                </>
            );
        },
        { actions },
    );
    flush();
    document.querySelector<HTMLButtonElement>("[data-action=plan]")?.click();
    await wait(0);
    flush();

    // take the first day offered
    const calendar = document.querySelector("[data-slot=date-picker-body]");
    const forms = document.querySelectorAll("form").length;
    const [first] =
        calendar?.querySelectorAll<HTMLElement>("[data-slot=date-picker-presets] button") ?? [];
    first?.click();
    await wait(0);

    expect({ forms, ran }).toEqual({ forms: 0, ran: [{ day: "2026-10-01" }] });
});

/** A trip to a place, in a time zone. */
const trip = defineObject(
    {
        name: "trip",
        plural: "trips",
        title: t`${plural(argument("count"), { one: "trip", other: "trips" })}`,
        scope: [principal.space],
        fields: {
            title: field.string().labeled(t`title`),
            place: field.string().labeled(t`place`),
            timeZone: field.string(TimeZone).labeled(t`time zone`),
        },
        traits: [presentable({ title: "title", properties: ["place", "timeZone"] })],
    },
    (method) => ({
        create: method.create({ title: t`New trip` }),
        pack: method.mutation({ title: t`Pack`, permission: "read" }),
    }),
);

test("return to a form with its values after a question inside it", async () => {
    // type a note's title
    stubPopovers();
    const ran: unknown[] = [];
    const createNote = note.action("create");
    const actions = new ActionRegistry();
    render(
        () => {
            onCleanup(actions.handle(createNote, { run: ({ values }) => void ran.push(values) }));
            onCleanup(actions.handle(rename, { run: ({ values }) => void ran.push(values) }));

            return <ActionDialog />;
        },
        { actions },
    );
    const first = actions.run(createNote, null);
    await settle();
    const title = present(
        document.querySelector<HTMLInputElement>("dialog[open] input[type=text]"),
        "the title",
    );
    title.value = "Plan";
    title.dispatchEvent(new Event("input", { bubbles: true }));
    flush();

    // ask for another name inside it, and close that
    const second = actions.run(rename, null);
    await settle();
    const shown = openTitles();
    [...document.querySelectorAll("dialog[open]")]
        .at(-1)
        ?.querySelector<HTMLButtonElement>("button[aria-label=Close]")
        ?.click();
    await settle();
    await second;
    const again = openTitles();

    // create the note
    document.querySelector<HTMLButtonElement>("dialog[open] button[type=submit]")?.click();
    await first;

    expect({ shown, again, ran }).toEqual({
        shown: ["Rename"],
        again: ["New note"],
        ran: [{ title: "Plan" }],
    });
});

test("create before the first value of an input is known", async () => {
    // ask for a note whose day is looked up
    stubPopovers();
    const create = note.action("create");
    const actions = new ActionRegistry();
    attachUnreachable(actions);
    render(() => <ActionDialog />, { actions });
    flush();
    const looking = Promise.withResolvers<JsonObject>();
    const answered = actions.answer({
        action: create,
        values: {},
        initial: looking.promise,
        title: null,
        asked: create.inputs,
        element: null,
        anchor: null,
        isAgain: false,
    });
    flush();

    // create with a title alone, then find the day
    const form = present(document.querySelector("form"), "the form");
    const heading = present(form.querySelector<HTMLInputElement>("input[type=text]"), "the title");
    heading.value = "Plan";
    heading.dispatchEvent(new Event("input", { bubbles: true }));
    flush();
    form.querySelector<HTMLButtonElement>("button[type=submit]")?.click();
    looking.resolve({ dueOn: "2027-01-08" });
    const answer = await answered;

    expect(answer?.values).toEqual({ title: "Plan", dueOn: "2027-01-08" });
});

test("create with a text field and the person's time zone", async () => {
    // start a trip, and run what the person creates
    stubPopovers();
    const ran: unknown[] = [];
    const create = trip.action("create");
    const actions = new ActionRegistry();
    const attaching = new AbortController();
    onTestFinished(() => attaching.abort());
    actions.attach(
        {
            open: ActionHost.closed,
            clients: new Map(),
            scope: Scope.universe.id,
            person: principal.user.reference(
                Scope.universe.id,
                "user-01996ab0-0000-7000-8000-000000000001",
            ),
            installation: "installation-1",
        },
        attaching.signal,
    );
    render(
        () => {
            onCleanup(actions.handle(create, { run: ({ values }) => void ran.push(values) }));

            return (
                <>
                    <ActionButton action={create} />
                    <ActionDialog />
                </>
            );
        },
        { actions },
    );
    flush();
    document.querySelector<HTMLButtonElement>("[data-action='trip.create']")?.click();
    await wait(0);
    flush();

    // type the title and the place, and create
    const form = present(document.querySelector("form"), "the form");
    const fields = [...form.querySelectorAll("[data-slot=field]:has([data-slot=field-label])")].map(
        (each) => each.textContent,
    );
    const chips = [...form.querySelectorAll("[data-slot=action-chips] button")].map(
        (each) => each.textContent,
    );
    const texts = [...form.querySelectorAll<HTMLInputElement>("input")].slice(0, 2);
    for (const [index, input] of texts.entries()) {
        input.value = present(["Summer", "Lisbon"][index], "the text");
        input.dispatchEvent(new Event("input", { bubbles: true }));
        flush();
    }
    form.querySelector<HTMLButtonElement>("button[type=submit]")?.click();
    await wait(0);

    expect({ fields, chips, placeholders: texts.map((each) => each.placeholder), ran }).toEqual({
        fields: ["Place"],
        chips: ["GMT+00:00"],
        placeholders: ["Title", "Set"],
        ran: [{ title: "Summer", place: "Lisbon", timeZone: "UTC" }],
    });
});

/** An order, which starts paid once it has a receipt. */
const order = defineObject(
    {
        name: "order",
        plural: "orders",
        title: t`${plural(argument("count"), { one: "order", other: "orders" })}`,
        scope: [principal.space],
        fields: {
            title: field.string().labeled(t`title`),
            status: field
                .state({
                    initial: "open",
                    starts: { paid: { title: { eq: "Paid" } } },
                    final: [],
                    moves: "any",
                    states: { open: { title: t`Open` }, paid: { title: t`Paid up` } },
                    transitions: {},
                })
                .labeled(t`status`),
        },
        traits: [presentable({ title: "title" })],
    },
    (method) => ({ create: method.create({ title: t`New order` }) }),
);

test("show the state a creation's values start it in", async () => {
    // attach a person, whom the conditions read, and open the form
    stubPopovers();
    const actions = new ActionRegistry();
    const attaching = new AbortController();
    onTestFinished(() => attaching.abort());
    actions.attach(
        {
            open: ActionHost.closed,
            clients: new Map(),
            scope: Scope.universe.id,
            person: principal.user.reference(
                Scope.universe.id,
                "user-01996ab0-0000-7000-8000-000000000001",
            ),
            installation: "installation-1",
        },
        attaching.signal,
    );
    const create = order.action("create");
    render(
        () => {
            const registry = useActions();
            onCleanup(registry.handle(create, { run: async () => {} }));

            return (
                <>
                    <ActionButton action={create} />
                    <ActionDialog />
                </>
            );
        },
        { actions },
    );
    flush();
    document.querySelector<HTMLButtonElement>("[data-action='order.create']")?.click();
    await wait(0);
    flush();

    // read the status before and after typing the title that pays it
    const form = present(document.querySelector("form"), "the form");
    const status = () => form.querySelector("[data-slot=action-chips] button")?.textContent;
    const before = status();
    const heading = present(form.querySelector<HTMLInputElement>("input[type=text]"), "the title");
    heading.value = "Paid";
    heading.dispatchEvent(new Event("input", { bubbles: true }));
    flush();

    expect([before, status()]).toEqual(["Open", "Paid up"]);
});

/** A clipboard item as a test reads it back: its data by type. */
class CopiedItem {
    /** The data by type. */
    readonly items: Readonly<Record<string, Promise<Blob>>>;

    /** Keep an item's data. */
    constructor(items: Readonly<Record<string, Promise<Blob>>>) {
        this.items = items;
    }
}

test("copy a creation as its command", async () => {
    // keep what the page copies
    stubPopovers();
    const copied: string[] = [];
    const clipboard = Object.getOwnPropertyDescriptor(navigator, "clipboard");
    Object.defineProperty(navigator, "clipboard", {
        configurable: true,
        value: {
            writeText: async (text: string) => {
                copied.push(text);
            },
            write: async ([item]: readonly CopiedItem[]) => {
                const blob = await present(item, "the copied item").items["text/plain"];
                copied.push(await present(blob, "the copied text").text());
            },
        },
    });
    const ClipboardItemBefore = globalThis.ClipboardItem;
    Object.defineProperty(globalThis, "ClipboardItem", { configurable: true, value: CopiedItem });
    onTestFinished(() => {
        Object.defineProperty(globalThis, "ClipboardItem", {
            configurable: true,
            value: ClipboardItemBefore,
        });
    });
    onTestFinished(() => {
        Object.defineProperty(
            navigator,
            "clipboard",
            clipboard ?? { configurable: true, value: undefined },
        );
    });

    // start a note, type a title with a quote, and copy the command
    const create = note.action("create");
    render(
        () => {
            const actions = useActions();
            onCleanup(actions.handle(create, { run: () => undefined }));

            return (
                <>
                    <ActionButton action={create} />
                    <ActionDialog />
                </>
            );
        },
        { actions: new ActionRegistry() },
    );
    flush();
    document.querySelector<HTMLButtonElement>("[data-action='note.create']")?.click();
    await wait(0);
    flush();
    const heading = present(
        document.querySelector<HTMLInputElement>("form input[type=text]"),
        "the title",
    );
    heading.value = "Plan Ada's trip";
    heading.dispatchEvent(new Event("input", { bubbles: true }));
    flush();

    // hold Option to show the command, then copy it
    heading.dispatchEvent(
        new KeyboardEvent("keydown", { key: "Alt", altKey: true, bubbles: true }),
    );
    await wait(0);
    flush();
    const shown = document.querySelector("form [data-slot=command-line] code")?.textContent;
    document.querySelector<HTMLButtonElement>("form [data-slot=copy-button]")?.click();
    await wait(0);

    // show and copy the title quoted as a shell reads it
    const command = "destack note create --title 'Plan Ada'\\''s trip'";
    expect({ shown, copied }).toEqual({ shown: command, copied: [command] });
});

test("label a form's object by its field", async () => {
    // ask for a note's title and its project in one form
    stubPopovers();
    const file = defineAction({
        name: "file",
        title: t`File`,
        icon: "circle",
        input: {
            title: field.string(schema.string()).labeled(t`title`),
            project: field.reference(project, { delete: "keep" }).labeled(t`project`),
        },
    });
    render(
        () => {
            const actions = useActions();
            onCleanup(actions.handle(file, { run: () => undefined }));

            return (
                <>
                    <ActionButton action={file} />
                    <ActionDialog />
                </>
            );
        },
        { actions: new ActionRegistry() },
    );
    flush();
    document.querySelector<HTMLButtonElement>("[data-action='file']")?.click();
    await wait(0);
    flush();

    // name the project's button by the label above it, and open its picker from it
    const form = present(document.querySelector("form"), "the form");
    const button = present(
        form.querySelector<HTMLButtonElement>("button[aria-haspopup]"),
        "the project's button",
    );
    const named = (button.getAttribute("aria-labelledby") ?? "")
        .split(" ")
        .map((id) => document.getElementById(id)?.textContent);

    expect({ named, text: button.textContent }).toEqual({
        named: ["Project"],
        text: "Project",
    });
});

test("toast a failed action", async () => {
    // press a button whose action throws, with the page's toaster
    stubPopovers();
    const reported: unknown[] = [];
    const report = vi.spyOn(globalThis, "reportError").mockImplementation((error) => {
        reported.push(error);
    });
    onTestFinished(() => report.mockRestore());
    const broken = new TypeError("broken");
    const { container } = render(() => {
        const actions = useActions();
        onCleanup(
            actions.handle(archive, {
                run: () => {
                    throw broken;
                },
            }),
        );

        return (
            <Toaster>
                <ActionButton action={archive} />
            </Toaster>
        );
    });
    flush();
    await pressButton(container, "Archive");
    const toasts = [...document.querySelectorAll("[data-slot=toast-title]")].map((each) =>
        (each.textContent ?? "").replaceAll(/[\u2066-\u2069]/gu, ""),
    );

    expect({ toasts, reported }).toEqual({
        toasts: ["“Archive” did not work"],
        reported: [broken],
    });
});

/** An errand, which a person or an agent does. */
const errand = defineObject(
    {
        name: "errand",
        plural: "errands",
        title: t`${plural(argument("count"), { one: "errand", other: "errands" })}`,
        scope: Scope.universe.id,
        fields: {
            title: field.string(schema.string()).labeled(t`title`),
            assignee: field
                .subject()
                .optional()
                .labeled(t`assignee`),
        },
    },
    (method) => ({ create: method.create() }),
);

/** The person of a page that reaches no scope. */
const PERSON = principal.user.reference(
    Scope.universe.id,
    "user-01996ab0-0000-7000-8000-000000000001",
);

/** Attach actions to a page that reaches no scope, until the test ends. */
function attachUnreachable(actions: ActionRegistry): void {
    const attaching = new AbortController();
    onTestFinished(() => attaching.abort());
    actions.attach(
        {
            open: ActionHost.closed,
            clients: new Map(),
            scope: Scope.universe.id,
            person: PERSON,
            installation: "installation-1",
        },
        attaching.signal,
    );
}

/** Read the texts of the elements a selector finds. */
function textsOf(selector: string): string[] {
    return [...document.querySelectorAll(selector)].map((each) => each.textContent.trim());
}

/** Type a title into the form on screen and submit it. */
async function submitTitle(text: string): Promise<void> {
    const form = present(document.querySelector("form"), "the form");
    const title = present(form.querySelector("input"), "the title");
    title.value = text;
    title.dispatchEvent(new Event("input", { bubbles: true }));
    flush();
    form.querySelector<HTMLButtonElement>("button[type=submit]")?.click();
    await settle();
}

test("create while the home that lists the people is unreachable", async () => {
    // start an errand
    stubPopovers();
    const ran: unknown[] = [];
    const create = errand.action("create");
    const actions = new ActionRegistry();
    attachUnreachable(actions);
    render(
        () => {
            onCleanup(actions.handle(create, { run: ({ values }) => void ran.push(values) }));

            return <ActionDialog />;
        },
        { actions },
    );
    const running = actions.run(create, null);
    await settle();

    // create it without an assignee
    const chips = textsOf("[data-slot=action-chips] button");
    await submitTitle("Buy flour");
    await running;

    expect({ chips, ran }).toEqual({ chips: ["Assignee"], ran: [{ title: "Buy flour" }] });
});

/** Hand a parcel to a person, whom another may accompany. */
const handOver = defineAction({
    name: "hand-over",
    title: t`Hand over`,
    icon: "circle",
    input: {
        title: field.string(schema.string()).labeled(t`title`),
        receiver: field.subject().labeled(t`receiver`),
        companion: field
            .subject()
            .optional()
            .labeled(t`companion`),
    },
});

test("require a person only where the input does, their list unreachable", async () => {
    // hand a parcel over, which creates nothing
    stubPopovers();
    const ran: unknown[] = [];
    const actions = new ActionRegistry();
    attachUnreachable(actions);
    render(
        () => {
            onCleanup(actions.handle(handOver, { run: ({ values }) => void ran.push(values) }));

            return <ActionDialog />;
        },
        { actions },
    );
    const running = actions.run(handOver, null);
    await settle();

    // submit it with a title only, then leave
    const opened = textsOf("form [data-slot=field]");
    await submitTitle("Flour");
    const refused = textsOf("form [data-slot=field]");
    document.querySelector<HTMLButtonElement>("dialog[open] button[aria-label=Close]")?.click();
    await running;

    expect({ opened, refused, ran }).toEqual({
        opened: ["Title", "ReceiverReceiver", "CompanionCompanion"],
        refused: ["Title", "ReceiverReceiverChoose an option", "CompanionCompanion"],
        ran: [],
    });
});

test("retry the choices of one input, the others staying usable", async () => {
    // rename a note while the list of its colors fails
    stubPopovers();
    const ran: unknown[] = [];
    let isFailing = true;
    const actions = new ActionRegistry();
    render(
        () => {
            onCleanup(
                actions.handle(rename, {
                    choices: (input) => {
                        if (input !== "color") {
                            return [];
                        } else if (isFailing) {
                            throw new TypeError("the colors are out of reach");
                        }

                        return [{ value: "blue", title: "Sea" }];
                    },
                    run: ({ values }) => void ran.push(values),
                }),
            );

            return <ActionDialog />;
        },
        { actions },
    );
    const running = actions.run(rename, null);
    await settle();
    const failed = {
        marks: textsOf("[data-slot=boundary-failure]").length,
        options: textsOf("form option"),
    };

    // list them again, then choose one
    isFailing = false;
    document.querySelector<HTMLElement>("[data-slot=boundary-failure]")?.click();
    await settle();
    const listed = {
        marks: textsOf("[data-slot=boundary-failure]").length,
        options: textsOf("form option"),
    };
    const color = present(document.querySelector<HTMLSelectElement>("form select"), "the color");
    color.value = present(color.options[0], "the first color").value;
    color.dispatchEvent(new Event("change", { bubbles: true }));
    await submitTitle("Lisbon");
    await running;

    // show a mark in place of the input that failed
    expect({ failed, listed, ran }).toEqual({
        failed: { marks: 1, options: [] },
        listed: { marks: 0, options: ["Sea", "Choose"] },
        ran: [{ title: "Lisbon", color: "blue", isShared: false }],
    });
});

test("retry the choices of the one input left", async () => {
    // rename a note whose color alone is left, the list of its colors failing
    stubPopovers();
    const ran: unknown[] = [];
    let isFailing = true;
    const actions = new ActionRegistry();
    render(
        () => {
            onCleanup(
                actions.handle(rename, {
                    choices: () => {
                        if (isFailing) {
                            throw new TypeError("the colors are out of reach");
                        }

                        return [{ value: "blue", title: "Sea" }];
                    },
                    run: ({ values }) => void ran.push(values),
                }),
            );

            return <ActionDialog />;
        },
        { actions },
    );
    const running = actions.run(rename, null, { title: "Lisbon", isShared: false });
    await settle();
    const marks = textsOf("[data-slot=overlay-failure]").length;

    // list them again, then pick one
    isFailing = false;
    document.querySelector<HTMLElement>("[data-slot=overlay-failure] button")?.click();
    await expect.poll(() => textsOf("[data-slot=command-item-title]")).toEqual(["Sea"]);
    typeDigit("1");
    await running;

    expect({ marks, ran }).toEqual({
        marks: 1,
        ran: [{ title: "Lisbon", color: "blue", isShared: false }],
    });
});

test("pick a choice by its digit once the choices are listed", async () => {
    // ask for a note's color alone, its choices held back
    stubPopovers();
    const ran: unknown[] = [];
    const actions = new ActionRegistry();
    const colors = Promise.withResolvers<readonly Choice[]>();
    vi.spyOn(actions, "choices").mockReturnValue(colors.promise);
    render(
        () => {
            onCleanup(actions.handle(rename, { run: ({ values }) => void ran.push(values) }));

            return <ActionDialog />;
        },
        { actions },
    );
    const running = actions.run(rename, null, { title: "Lisbon", isShared: false });
    await settle();

    // type a digit before they are listed, and after
    const errors: unknown[] = [];
    const report = (event: ErrorEvent) => {
        event.preventDefault();
        errors.push(event.error);
    };
    window.addEventListener("error", report);
    onTestFinished(() => window.removeEventListener("error", report));
    typeDigit("2");
    await settle();
    const before = [...ran];
    colors.resolve([
        { value: "red", title: "Brick" },
        { value: "blue", title: "Sea" },
    ]);
    await expect.poll(() => textsOf("[data-slot=command-item-title]")).toEqual(["Brick", "Sea"]);
    typeDigit("2");
    await running;

    expect({ errors, before, ran }).toEqual({
        errors: [],
        before: [],
        ran: [{ title: "Lisbon", color: "blue", isShared: false }],
    });
});

/** Type a digit into the open dialog's search. */
function typeDigit(key: string): void {
    const search = present(document.querySelector("dialog[open] input"), "the search");
    search.dispatchEvent(new KeyboardEvent("keydown", { key, bubbles: true, cancelable: true }));
}

/** A sketch, whose question names its space. */
const sketch = defineObject(
    {
        name: "sketch",
        plural: "sketches",
        title: t`${plural(argument("count"), { one: "sketch", other: "sketches" })}`,
        scope: Scope.universe.id,
        fields: { title: field.string(schema.string()).labeled(t`title`) },
    },
    (method) => ({
        create: method.create(),
        delete: method.delete({
            question: t`Delete ${argument("objects")} from ${argument("space")}?`,
        }),
    }),
);

/** A board, whose deletion leaves its sketches. */
const board = defineObject(
    {
        name: "board",
        plural: "boards",
        title: t`${plural(argument("count"), { one: "board", other: "boards" })}`,
        scope: Scope.universe.id,
        fields: { title: field.string(schema.string()).labeled(t`title`) },
    },
    (method) => ({
        create: method.create(),
        delete: method.delete({ description: t`Its sketches stay.` }),
    }),
);

/** Open a device with sketches and boards whose server never answers, for a page's actions. */
async function openBoards() {
    // keep both types on a device whose server never answers
    stubPopovers();
    const environment = testWorld().simulation.environment("view");
    const objects = { sketch, board };
    const storage = await TestDatabase.create(DeviceReplica.tables(objects), { environment });
    await DeviceReplica.migrate(storage.database, Scope.universe.id, objects);
    const person = principal.user.reference(
        Scope.universe.id,
        "user-01996ab0-0000-7000-8000-000000000001",
    );
    const client = await DeviceReplica.open({
        environment,
        database: storage.database,
        objects,
        scope: Scope.universe.id,
        caller: person,
        remote: ObjectRemote.unanswered(),
    });
    onTestFinished(async () => {
        await client.$close();
        await storage.close();
    });

    // run the page's actions there
    const actions = new ActionRegistry();
    const attaching = new AbortController();
    onTestFinished(() => attaching.abort());
    actions.attach(
        {
            open: ActionHost.closed,
            clients: new Map([[Scope.universe.id, client]]),
            scope: Scope.universe.id,
            person,
            installation: "installation-1",
        },
        attaching.signal,
    );

    return { actions, client };
}

test("describe a removal before it runs", async () => {
    // confirm each type's deletion while its object loads, cancelling it
    const { actions, client } = await openBoards();
    const plan = await client.sketch.create({ title: "Plan" }).predicted;
    const wall = await client.board.create({ title: "Wall" }).predicted;
    render(
        () => (
            <MountRoot mount={{ ...testMount(null), open: () => new Promise(() => {}) }}>
                <ActionDialog />
            </MountRoot>
        ),
        { actions },
    );
    flush();
    const describe = async (type: typeof sketch | typeof board, id: string) => {
        // start the deletion
        const remove = type.action("delete");
        const run = actions.run(
            remove,
            null,
            JsonValue.object(remove.on([type.reference(Scope.universe.id, id)])),
        );

        // read the question once it opens, then cancel it
        const text = await vi.waitFor(() => {
            flush();

            return present(
                document.querySelector("[data-slot=alert-dialog-description]"),
                "the question",
            ).textContent;
        });
        document.querySelector<HTMLButtonElement>("[data-slot=alert-dialog-cancel]")?.click();
        await run;
        flush();

        return text;
    };

    // expect the board's own description, and the default for the sketch
    expect([await describe(board, wall.id), await describe(sketch, plan.id)]).toEqual([
        "Its sketches stay.",
        "You cannot undo this.",
    ]);
});

test("confirm a removal without the space", async () => {
    // refuse the page its space while the server is away
    const refusal = ObjectError.of("SERVER_UNAVAILABLE", "server is unavailable: it starts");
    const { actions, client } = await openBoards();
    const wall = await client.board.create({ title: "Wall" }).predicted;
    const plan = await client.sketch.create({ title: "Plan" }).predicted;
    render(
        () => (
            <MountRoot
                mount={{
                    ...testMount(null),
                    clients: () => new Map([[Scope.universe.id, client]]),
                    open: async () => await Promise.reject(refusal),
                }}
            >
                <ActionDialog />
            </MountRoot>
        ),
        { actions },
    );

    // read each question once the refusal arrived, then cancel it
    const shown: (string | null | undefined)[] = [];
    const targets = [
        { remove: board.action("delete"), target: board.reference(Scope.universe.id, wall.id) },
        { remove: sketch.action("delete"), target: sketch.reference(Scope.universe.id, plan.id) },
    ];
    for (const { remove, target } of targets) {
        const run = actions.run(remove, null, JsonValue.object(remove.on([target])));
        await vi.waitFor(() => {
            flush();
            present(document.querySelector("[data-slot=alert-dialog-title]"), "the question");
        });
        await settle();
        shown.push(document.querySelector("[data-slot=alert-dialog-content]")?.textContent);
        document.querySelector<HTMLButtonElement>("[data-slot=alert-dialog-cancel]")?.click();
        await run;
        flush();
    }

    // expect both questions, the one that names a space without its title
    expect(shown).toEqual([
        "Delete \u{2068}“\u{2068}Wall\u{2069}”\u{2069}?Its sketches stay.CancelDelete",
        "Delete \u{2068}“\u{2068}Plan\u{2069}”\u{2069} from \u{2068}this space\u{2069}?You cannot undo this.CancelDelete",
    ]);
});

/** Read the popover a form shows in. */
function surface(): Element | null | undefined {
    return document.querySelector("form")?.closest("[data-slot=popover-content]");
}

test("run nothing after cancel, the form standing beside its button", async () => {
    // cancel the form, then open it again
    stubPopovers();
    const { container, ran } = drawNote();
    await pressButton(container, "Rename");
    const opened = surface();
    [...document.querySelectorAll("button")].find((each) => each.textContent === "Cancel")?.click();
    await wait(0);
    flush();
    const closed = opened?.hasAttribute("data-open");
    await pressButton(container, "Rename");
    const isOpen = surface()?.hasAttribute("data-open");

    expect({ ran, closed, isOpen }).toEqual({ ran: [], closed: false, isOpen: true });
});

/** Pin the note. */
const pin = defineAction({ name: "note.pin", title: t`Pin`, icon: "circle" });

/** Set the note's color. */
const paint = defineAction({
    name: "note.paint",
    title: t`Color`,
    icon: "circle",
    input: {
        color: field
            .enum({
                red: { title: t`Red`, color: "red" },
                blue: { title: t`Blue`, color: "blue" },
            })
            .labeled(t`color`),
    },
});

/** Put the note a number of days off. */
const postpone = defineAction({
    name: "note.postpone",
    title: t`Postpone`,
    icon: "circle",
    summary: t`Postpone by ${plural(argument("days"), { one: "# day", other: "# days" })}`,
    input: { days: field.integer() },
});

test("show checked state and submenus", async () => {
    // draw a note's menu and its pin button
    stubPopovers();
    const ran: unknown[] = [];
    const [isPinned, setPinned] = createSignal(false);
    const { container } = render(() => {
        const actions = useActions();
        onCleanup(actions.handle(pin, { isOn: isPinned, run: () => void setPinned((is) => !is) }));
        onCleanup(actions.handle(paint, { run: ({ values }) => void ran.push(values) }));
        onCleanup(actions.handle(postpone, { run: ({ values }) => void ran.push(values) }));

        return (
            <>
                <ActionButton action={pin} isIconOnly />
                <DropdownMenu defaultOpen>
                    <DropdownMenuTrigger>Note</DropdownMenuTrigger>
                    <DropdownMenuContent>
                        <MenuAction action={pin} />
                        <MenuAction action={paint} />
                        <MenuAction action={postpone} given={{ days: 3 }} />
                    </DropdownMenuContent>
                </DropdownMenu>
            </>
        );
    });
    flush();
    await wait(0);
    flush();
    const read = () =>
        [...container.querySelectorAll<HTMLElement>("[data-menu-item]")].map((each) => [
            each.getAttribute("role"),
            (each.textContent ?? "").replaceAll(/[\u2066-\u2069]/gu, ""),
            each.getAttribute("aria-checked"),
        ]);
    const before = read();

    // read the icon layer the pin button shows: its outline, or its fill once pinned
    const [button] = container.querySelectorAll("button");
    const icon = () =>
        [...(button?.querySelectorAll("svg") ?? [])]
            .filter((layer) => !layer.classList.contains("xg01cxk"))
            .map((layer) => layer.querySelector("use")?.getAttribute("href"));
    const outlined = icon();

    // pin by the button, then open the colors
    button?.click();
    await settle();
    const pressed = button?.getAttribute("aria-pressed");
    const filled = icon();
    const color = [...container.querySelectorAll<HTMLElement>("[data-menu-item]")].find(
        (each) => each.textContent === "Color",
    );
    color?.focus();
    color?.dispatchEvent(new KeyboardEvent("keydown", { key: "ArrowRight", bubbles: true }));
    flush();
    await wait(0);
    flush();
    const colors = read();

    // pick blue, then reopen the menu and postpone by the given days
    const item = (text: string) =>
        [...container.querySelectorAll<HTMLElement>("[data-menu-item]")].find(
            (each) => each.textContent === text,
        );
    item("Blue")?.click();
    await wait(0);
    container.querySelector<HTMLElement>("[data-slot=dropdown-menu-trigger]")?.click();
    flush();
    item("Postpone by 3 days")?.click();
    await wait(0);

    expect({ before, colors, pressed, icons: [outlined, filled], ran }).toEqual({
        before: [
            ["menuitemcheckbox", "Pin", "false"],
            ["menuitem", "Color", null],
            ["menuitem", "Postpone by 3 days", null],
        ],
        colors: [
            ["menuitemcheckbox", "Pin", "true"],
            ["menuitem", "Color", null],
            ["menuitemradio", "Red", "false"],
            ["menuitemradio", "Blue", "false"],
            ["menuitem", "Postpone by 3 days", null],
        ],
        pressed: "true",
        icons: [["#icon-circle"], ["#icon-fill-circle"]],
        ran: [{ color: "blue" }, { days: 3 }],
    });
});

test("enable a late handled button", async () => {
    // show the button inside an element that handles the action
    const ran: string[] = [];
    const [isShown, setShown] = createSignal(false, { ownedWrite: true });
    const { container } = render(
        () => (
            <section ref={handle(archive, { run: () => void ran.push("archive") })}>
                <Show when={isShown()}>
                    <ActionButton action={archive} />
                </Show>
            </section>
        ),
        { actions: new ActionRegistry() },
    );
    flush();
    setShown(true);
    flush();
    await wait(0);
    const button = container.querySelector("button");
    button?.click();
    flush();

    expect([button?.getAttribute("aria-disabled"), ran]).toEqual([null, ["archive"]]);
});

test("disable a button without unfocusing it", async () => {
    // enable the action, press, and disable it again
    const ran: string[] = [];
    const [isEnabled, setEnabled] = createSignal(false, { ownedWrite: true });
    const { container } = render(
        () => {
            const actions = useActions();
            onCleanup(actions.handle(archive, { isEnabled, run: () => void ran.push("archive") }));

            return <ActionButton action={archive} />;
        },
        { actions: new ActionRegistry() },
    );
    flush();
    await wait(0);
    const button = container.querySelector("button");
    const states = [false, true, false].map((next) => {
        setEnabled(next);
        flush();
        button?.click();
        flush();

        return [button?.getAttribute("aria-disabled"), button?.disabled, ran.length];
    });

    expect(states).toEqual([
        ["true", false, 0],
        [null, false, 1],
        ["true", false, 1],
    ]);
});

test("label icon-only buttons by action", () => {
    const { container } = render(
        () => {
            const actions = useActions();
            onCleanup(actions.handle(archive, { run: () => undefined }));

            return (
                <>
                    <ActionButton action={archive} isIconOnly />
                    <ActionButton action={archive} isIconOnly aria-label="Archive the done tasks" />
                </>
            );
        },
        { actions: new ActionRegistry() },
    );
    flush();

    expect(
        [...container.querySelectorAll("button")].map((button) =>
            button.getAttribute("aria-label"),
        ),
    ).toEqual(["Archive", "Archive the done tasks"]);
});

test("show the title of an action without an icon", () => {
    // ask for the icon alone of an action that has none
    const { container } = render(() => <ActionButton action={trip.action("pack")} isIconOnly />, {
        actions: new ActionRegistry(),
    });
    flush();
    const button = container.querySelector("button");

    expect({
        text: button?.textContent,
        label: button?.getAttribute("aria-label"),
        icons: container.querySelectorAll("svg").length,
    }).toEqual({ text: "Pack", label: null, icons: 0 });
});

test("follow a link instead of acting", async () => {
    const ran: string[] = [];
    const [isEnabled, setEnabled] = createSignal(true, { ownedWrite: true });
    const { container } = render(
        () => {
            const actions = useActions();
            onCleanup(actions.handle(archive, { isEnabled, run: () => void ran.push("archive") }));

            return <ActionButton action={archive} href="#archive" download="archive.zip" />;
        },
        { actions: new ActionRegistry() },
    );
    flush();
    await wait(0);
    const link = container.querySelector("a");
    const follow = () =>
        link?.dispatchEvent(new MouseEvent("click", { cancelable: true, bubbles: true }));
    const followed = follow();
    setEnabled(false);
    flush();

    expect({
        link: [link?.getAttribute("href"), link?.download, link?.target, link?.rel],
        followed: [followed, follow()],
        ran,
    }).toEqual({
        link: ["#archive", "archive.zip", "_blank", "noreferrer"],
        followed: [true, false],
        ran: [],
    });
});

test("style a button under its tooltip", () => {
    const { container } = render(
        () => (
            <>
                <Button loading={false} />
                <ActionButton action={archive} />
            </>
        ),
        { actions: new ActionRegistry() },
    );
    const [plain, action] = container.querySelectorAll("button");

    expect(action?.className).toBe(present(plain, "the plain button").className);
});

/** Change the status of a task. */
const changeStatus = defineAction({
    name: "changeStatus",
    title: t`Change status`,
    icon: "circle",
    input: { status: field.string().labeled(t`status`) },
});

/** Draw a task's status beside a button that changes it. */
function drawTask() {
    stubPopovers();
    const [status, setStatus] = createSignal("todo");
    const { container } = render(
        () => {
            const actions = useActions();
            onCleanup(
                actions.handle(changeStatus, {
                    choices: () => [
                        { value: "todo", title: "To do" },
                        { value: "done", title: "Done" },
                    ],
                    current: () => [status()],
                    target: () => "Pack",
                    run: ({ values }) => void setStatus(values.status),
                }),
            );

            return (
                <>
                    <ActionSelect action={changeStatus} />
                    <ActionDialog />
                </>
            );
        },
        { actions: new ActionRegistry() },
    );

    return { container, status };
}

/** Set who answers a task. */
const assign = defineAction({
    name: "assign",
    title: t`Assign`,
    icon: "circle",
    input: {
        assignee: field
            .reference(principal.user)
            .optional()
            .labeled(t`assignee`),
    },
});

test("show a loading value apart from none", async () => {
    // select a person whose scope never opens, then nobody
    const actions = new ActionRegistry();
    const attaching = new AbortController();
    onTestFinished(() => attaching.abort());
    actions.attach(
        {
            open: () => new Promise(() => {}),
            clients: new Map(),
            scope: Scope.universe.id,
            person: PERSON,
            installation: "installation-1",
        },
        attaching.signal,
    );
    const shown = [];
    for (const values of [[JsonValue.object(PERSON)], [null]]) {
        const { container } = render(
            () => <ActionSelect action={assign} values={values} placeholder="Set" />,
            { actions },
        );
        await wait(0);
        flush();
        const button = container.querySelector("[data-slot=action-select]");
        shown.push({
            text: button?.textContent,
            isEmpty: button?.hasAttribute("data-empty"),
            isLoading: button?.querySelector("[data-slot=skeleton]") !== null,
        });
    }

    expect(shown).toEqual([
        { text: "", isEmpty: false, isLoading: true },
        { text: "Set", isEmpty: true, isLoading: false },
    ]);
});

test("show no value without objects", async () => {
    // select a person where the page has no object to read
    const { container } = render(
        () => {
            const actions = useActions();
            onCleanup(actions.handle(assign, { choices: () => [], run: () => undefined }));

            return <ActionSelect action={assign} placeholder="Set" />;
        },
        { actions: new ActionRegistry() },
    );
    await wait(0);
    flush();

    // expect the placeholder instead of a loading value
    const button = container.querySelector("[data-slot=action-select]");
    expect({
        text: button?.textContent,
        isEmpty: button?.hasAttribute("data-empty"),
        isLoading: button?.querySelector("[data-slot=skeleton]") !== null,
    }).toEqual({ text: "Set", isEmpty: true, isLoading: false });
});

test("show and change the set value", async () => {
    // read the value and open its menu
    const { container, status } = drawTask();
    await wait(0);
    flush();
    const button = container.querySelector<HTMLElement>("[data-slot=action-select]");
    const before = button?.textContent;
    button?.click();
    await wait(0);
    flush();
    const items = [...document.querySelectorAll<HTMLElement>("[role=menuitemradio]")];
    const listed = items.map((item) => [item.textContent, item.getAttribute("aria-checked")]);
    const searching = document.querySelector<HTMLInputElement>("[data-slot=menu-search]");
    const search = searching?.getAttribute("placeholder");

    // search for the second, then pick it
    if (searching !== null) {
        searching.value = "don";
        searching.dispatchEvent(new InputEvent("input", { bubbles: true }));
    }
    await wait(0);
    flush();
    const found = [...document.querySelectorAll<HTMLElement>("[role=menuitemradio]")];
    const titles = found.map((item) => item.textContent);
    found[0]?.click();
    await wait(0);
    flush();

    // expect the set value marked, a search titled by the input that finds one, and the new value
    const shown = { before, listed, search, titles, after: button?.textContent };
    expect({ ...shown, status: status() }).toEqual({
        before: "To do",
        listed: [
            ["To do", "true"],
            ["Done", "false"],
        ],
        search: "Status",
        titles: ["Done"],
        status: "done",
        after: "Done",
    });
});

/** Estimate a task. */
const estimate = defineAction({
    name: "estimate",
    title: t`Change estimate`,
    icon: "hourglass",
    input: { estimate: field.duration("millisecond").labeled(t`estimate`) },
});

test("take a typed duration from a select menu", async () => {
    // show a task's estimate of three hours in a select
    stubPopovers();
    const [length, setLength] = createSignal(10_800_000);
    const { container } = render(
        () => {
            const actions = useActions();
            onCleanup(
                actions.handle(estimate, {
                    current: () => [length()],
                    target: () => "Pack",
                    run: ({ values }) => void setLength(values.estimate),
                }),
            );

            return <ActionSelect action={estimate} />;
        },
        { actions: new ActionRegistry() },
    );
    await wait(0);
    flush();

    // open the menu, read the field, then type 90m and press Enter
    container.querySelector<HTMLElement>("[data-slot=action-select]")?.click();
    await wait(0);
    flush();
    const typed = present(
        document.querySelector<HTMLInputElement>("input[aria-label=Estimate]"),
        "the estimate's field",
    );
    const shown = typed.value;
    typed.value = "90m";
    typed.dispatchEvent(new InputEvent("input", { bubbles: true }));
    flush();
    typed.dispatchEvent(
        new KeyboardEvent("keydown", { key: "Enter", bubbles: true, cancelable: true }),
    );
    await wait(0);
    flush();

    expect({ shown, length: length() }).toEqual({ shown: "3h", length: 5_400_000 });
});

test("type an input beside one whose handler lists choices", async () => {
    // rename a note whose color and sharing are given
    stubPopovers();
    const ran: unknown[] = [];
    const actions = new ActionRegistry();
    render(
        () => {
            onCleanup(
                actions.handle(rename, {
                    choices: (input) =>
                        input === "color" ? [{ value: "blue", title: "Sea" }] : [],
                    run: ({ values }) => void ran.push(values),
                }),
            );

            return <ActionDialog />;
        },
        { actions },
    );
    const running = actions.run(rename, null, { color: "blue", isShared: false });
    await settle();
    await submitTitle("Lisbon");
    await running;

    expect(ran).toEqual([{ title: "Lisbon", color: "blue", isShared: false }]);
});

/** A journal, which entries go in. */
const journal = defineObject(
    {
        name: "journal",
        plural: "journals",
        title: t`${plural(argument("count"), { one: "journal", other: "journals" })}`,
        scope: Scope.universe.id,
        fields: {
            owner: field
                .reference(principal.user)
                .caller()
                .labeled(t`owner`),
            title: field.string(schema.string()).labeled(t`title`),
        },
        traits: [presentable({ title: "title" })],
        access: {
            permissions: { read: relation("owner"), write: relation("owner") },
            reserved: ["read", "write"],
        },
    },
    (method) => ({ list: method.list(), create: method.create() }),
);

/** An entry of a journal. */
const entry = defineObject(
    {
        name: "entry",
        plural: "entries",
        title: t`${plural(argument("count"), { one: "entry", other: "entries" })}`,
        scope: Scope.universe.id,
        fields: { title: field.string(schema.string()).labeled(t`title`) },
        traits: [presentable({ title: "title" }), nested({ in: journal, add: "write" })],
        access: {
            permissions: { read: through("parent", "read"), write: through("parent", "write") },
        },
    },
    (method) => ({ list: method.list(), create: method.create() }),
);

test("submit an entry before its possible journals are known", async () => {
    // hold back whether there is a journal
    stubPopovers();
    const ran: unknown[] = [];
    const create = entry.action("create");
    const actions = new ActionRegistry();
    const journals = Promise.withResolvers<undefined>();
    vi.spyOn(actions, "firstParent").mockReturnValue(journals.promise);
    render(
        () => {
            onCleanup(actions.handle(create, { run: ({ values }) => void ran.push(values) }));

            return (
                <MountRoot mount={testMount(null)}>
                    <ActionDialog />
                </MountRoot>
            );
        },
        { actions },
    );
    const running = actions.run(create, null);
    await settle();

    // submit it, then learn that there are several
    await submitTitle("Monday");
    const before = textsOf("form [role=alert]");
    journals.resolve(undefined);
    await settle();
    const after = textsOf("form [role=alert]");
    document.querySelector<HTMLButtonElement>("dialog[open] button[aria-label=Close]")?.click();
    await running;

    // expect it to wait, then to ask for a journal
    expect({ before, after, ran }).toEqual({ before: [], after: ["Choose an option"], ran: [] });
});

test("create no journal for an entry closed before its journals are known", async () => {
    // hold back whether there is a journal, and create one where there is none
    stubPopovers();
    const ran: unknown[] = [];
    const create = entry.action("create");
    const creation = journal.action("create");
    const actions = new ActionRegistry();
    const journals = Promise.withResolvers<Awaited<ReturnType<ActionRegistry["firstParent"]>>>();
    vi.spyOn(actions, "firstParent").mockReturnValue(journals.promise);
    render(
        () => {
            onCleanup(actions.handle(create, { run: ({ values }) => void ran.push(values) }));
            onCleanup(actions.handle(creation, { run: ({ values }) => void ran.push(values) }));

            return (
                <MountRoot mount={testMount(null)}>
                    <ActionDialog />
                </MountRoot>
            );
        },
        { actions },
    );
    const running = actions.run(create, null);
    await settle();

    // submit the entry and close it, then learn that there is no journal
    await submitTitle("Monday");
    document.querySelector<HTMLButtonElement>("dialog[open] button[aria-label=Close]")?.click();
    await running;
    const input = present(
        create.inputs.find((each) => ActionRegistry.isParent(create, each)),
        "the parent's input",
    );
    journals.resolve({ input, creation, values: { title: "Journal" } });
    await settle();

    expect(ran).toEqual([]);
});

test("close the dialog and surface the error when a run throws before calling", async () => {
    // open a creation dialog whose call resolution throws after the person submits
    stubPopovers();
    const ran: unknown[] = [];
    const create = errand.action("create");
    const actions = new ActionRegistry();
    render(
        () => {
            onCleanup(actions.handle(create, { run: ({ values }) => void ran.push(values) }));

            return (
                <MountRoot mount={testMount(null)}>
                    <ActionDialog />
                </MountRoot>
            );
        },
        { actions },
    );
    const running = actions.run(create, null);
    await settle();
    expect(document.querySelectorAll("dialog[open]").length).toBe(1);

    // fail resolution right after submit, before the run enters its call
    const call = present(create.call, "errand create call");
    const resolve = vi.spyOn(call, "resolve").mockImplementation(() => {
        throw new Error("boom before call");
    });
    onTestFinished(() => resolve.mockRestore());

    const outcome = running.catch((error: unknown) => error);
    await submitTitle("Draft");
    expect(await outcome).toBeInstanceOf(Error);
    await settle();
    flush();

    expect({
        openDialogs: document.querySelectorAll("dialog[open]").length,
        ran,
    }).toEqual({ openDialogs: 0, ran: [] });
});
