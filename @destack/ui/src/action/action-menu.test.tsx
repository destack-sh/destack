import { t } from "@destack/locale";
import { principal, through } from "@destack/access";
import {
    type Action,
    archivable,
    defineAction,
    selected,
    defineObject,
    field,
    presentable,
    trashable,
    relationship,
} from "@destack/object";
import { expect, onTestFinished, test } from "@destack/test";
import { DeclarationName } from "@destack/package";
import { present, schema } from "@destack/schema";
import {
    ActionRegistry,
    createSignal,
    flush,
    type MenuEntry,
    type MenuSource,
    onCleanup,
    palette,
    reload,
} from "@destack/view";
import { render, stubPopovers, testWorld, wait } from "@destack/view/test";
import {
    duplicateItems,
    items,
    moveItems,
    openItem,
    openMenu,
    placeItems,
    removeItems,
    ActionMenu,
    MenuEntryList,
} from "./index.ts";
import { mainActions } from "./action-menu.tsx";
import { DropdownMenu, DropdownMenuContent, DropdownMenuTrigger } from "../dropdown-menu/index.ts";
import { MenuAutocomplete } from "../menu/index.ts";

/** A chore with more properties than a bar has room for, which people archive and delete. */
const chore = defineObject(
    {
        name: "chore",
        plural: "chores",
        icon: "circle",
        title: t`chores`,
        scope: [principal.space],
        fields: {
            title: field.string(schema.string().max(100)).labeled(t`title`),
            room: field.enum(["kitchen", "garden"]).labeled(t`room`),
            size: field.enum(["small", "large"]).labeled(t`size`),
            effort: field.enum(["low", "high"]).labeled(t`effort`),
            mood: field
                .enum(["good", "bad"])
                .personal()
                .labeled(t`mood`),
            status: field.enum(["open", "done"]).labeled(t`status`),
        },
        access: {
            permissions: { read: through("scope", "read"), write: through("scope", "write") },
        },
        traits: [
            presentable({ properties: ["status", "mood", "effort", "size", "room"] }),
            archivable({ by: "write" }),
            trashable({ by: "write" }),
        ],
    },
    (method) => ({ create: method.create(), update: method.update() }),
);

/** Set the color of notes. */
const paint = defineAction({
    name: "paint",
    title: t`Paint`,
    icon: "circle",
    input: { items, color: field.enum(["red", "blue"]).labeled(t`color`) },
});

/** Sweep the chores the person is at. */
const sweep = defineAction({
    name: "chore.sweep",
    title: t`Sweep`,
    icon: "circle",
    input: { chores: selected(chore) },
    call: ({ chores }) => chores.prepare("update", { room: "kitchen" }),
});

/** Finish the chores the person is at, which the status beside it does too. */
const finish = defineAction({
    name: "chore.finish",
    title: t`Finish`,
    icon: "circle",
    input: { chores: selected(chore) },
    call: ({ chores }) => chores.prepare("update", { status: "done" }),
});

/** Mark the chores the person is at with a time. */
const stamp = defineAction({
    name: "stamp",
    title: t`Stamp`,
    icon: "circle",
    input: { chores: selected(chore), at: field.time().labeled(t`time`) },
});

/** Link the chores the person is at. */
const connect = defineAction({
    name: "connect",
    title: t`Connect`,
    icon: "circle",
    input: { chores: selected(chore), other: field.enum(["one", "two"]).labeled(t`other`) },
});

/** Set when notes are due. */
const schedule = defineAction({
    name: "schedule",
    title: t`Schedule`,
    icon: "circle",
    input: { items, due: field.date().labeled(t`due`) },
});

/** Add a note, on nothing. */
const add = defineAction({ name: "add", title: t`Add note`, icon: "circle" });

/** Draw two notes with a page menu, recording what runs. */
function drawNotes() {
    stubPopovers();
    const ran: unknown[] = [];
    const actions = new ActionRegistry();
    const record = (name: string) => ({
        run: ({ values }: { readonly values: unknown }) => void ran.push([name, values]),
    });
    const { container } = render(
        () => {
            onCleanup(actions.handle(removeItems, record("remove")));
            onCleanup(
                actions.handle(moveItems, {
                    ...record("move"),
                    accepts: ({ direction }) => direction !== "left" && direction !== "right",
                }),
            );
            onCleanup(actions.handle(paint, record("paint")));
            onCleanup(
                actions.handle(schedule, {
                    ...record("schedule"),
                    current: () => ["2026-12-03"],
                }),
            );
            onCleanup(actions.handle(duplicateItems, record("duplicate")));
            onCleanup(actions.handle(openItem, record("open")));
            onCleanup(actions.handle(add, record("add")));

            return (
                <main>
                    <ul
                        ref={placeItems({
                            targets: (element) => {
                                const key = element?.closest("li")?.dataset["key"];

                                return key === undefined ? [] : [key];
                            },
                        })}
                    >
                        <li data-key="a" tabindex="0">
                            Apples <input />
                        </li>
                        <li data-key="b" tabindex="0">
                            Bread
                        </li>
                    </ul>
                    <ActionMenu />
                </main>
            );
        },
        { actions },
    );
    flush();

    return { container, ran, actions };
}

/** Ask for the menu at an element, reporting whether the page took it from the browser. */
async function askAt(element: Element | null | undefined): Promise<boolean> {
    const event = new MouseEvent("contextmenu", { bubbles: true, cancelable: true });
    element?.dispatchEvent(event);
    flush();

    // wait for the actions the rows allow
    await wait(0);
    flush();

    return event.defaultPrevented;
}

/** Read an item's title: its text without its icon and keys. */
function titleOf(item: Element): string {
    return [...item.childNodes]
        .filter((node) => node.nodeType === Node.TEXT_NODE)
        .map((node) => node.textContent)
        .join("");
}

/** List the titles of the open menu's items, the submenu's after it. */
function listed(): (string | undefined)[] {
    return [...document.querySelectorAll("[data-menu-item]")].map((item) => titleOf(item));
}

test("open under a finger resting on an item", async () => {
    // hold a finger on a field, on nothing and on a note
    const { container } = drawNotes();
    const { simulation } = testWorld();
    const opened: (readonly [string, readonly (string | undefined)[]])[] = [];
    for (const selector of ["input", "main", "[data-key=b]"]) {
        const element = container.querySelector(selector);
        const touch = { bubbles: true, pointerType: "touch", pointerId: 1, width: 20, height: 20 };
        element?.dispatchEvent(new PointerEvent("pointerdown", touch));
        await simulation.sleep(500);
        element?.dispatchEvent(new PointerEvent("pointerup", touch));
        flush();
        opened.push([selector, listed()]);
    }

    expect(opened).toEqual([
        ["input", []],
        ["main", []],
        ["[data-key=b]", ["Open", "Move", "Paint", "Schedule", "Duplicate", "Delete"]],
    ]);
});

test("run a grouped item action", async () => {
    // ask at the second note
    const { container, ran } = drawNotes();
    const isTaken = await askAt(container.querySelector("[data-key=b]"));
    const titles = listed();
    const duplicate = [...document.querySelectorAll<HTMLElement>("[data-menu-item]")].find((item) =>
        item.textContent.startsWith("Duplicate"),
    );
    duplicate?.click();
    flush();

    // open the move submenu, which offers the directions the list takes, and move down
    await askAt(container.querySelector("[data-key=b]"));
    const move = [...document.querySelectorAll<HTMLElement>("[data-menu-item]")].find(
        (item) => titleOf(item) === "Move",
    );
    move?.click();
    await wait(0);
    flush();
    const submenu = document.getElementById(move?.getAttribute("aria-controls") ?? "");
    const moves = [...(submenu?.querySelectorAll("[data-menu-item]") ?? [])].map(
        (item) => item.textContent,
    );
    [...document.querySelectorAll<HTMLElement>("[data-menu-item]")]
        .find((item) => item.textContent.startsWith("Down"))
        ?.click();
    await wait(0);
    flush();

    expect({ isTaken, titles, moves, ran }).toEqual({
        isTaken: true,
        titles: ["Open", "Move", "Paint", "Schedule", "Duplicate", "Delete"],
        moves: ["UpCtrl+Shift+↑", "DownCtrl+Shift+↓"],
        ran: [
            ["duplicate", { items: ["b"] }],
            ["move", { items: ["b"], direction: "down" }],
        ],
    });
});

test("show why the actions are missing, and read them again", async () => {
    // refuse the first read of the actions
    const { container, actions } = drawNotes();
    const on = actions.on.bind(actions);
    actions.on = async () => await Promise.reject(new TypeError("the rows are unavailable"));
    await askAt(container.querySelector("[data-key=b]"));
    const failure = "[data-slot=boundary-failure]";
    const mark = document.querySelector<HTMLElement>(failure);

    // retry once the rows are there
    actions.on = on;
    mark?.click();
    flush();
    await wait(0);
    flush();

    expect({
        isShown: mark !== null,
        isStillShown: document.querySelector(failure) !== null,
        titles: listed(),
    }).toEqual({
        isShown: true,
        isStillShown: false,
        titles: ["Open", "Move", "Paint", "Schedule", "Duplicate", "Delete"],
    });
});

test("close where no action loads", async () => {
    // find no action on a note once they load
    const { container, actions } = drawNotes();
    actions.on = async () => await Promise.resolve([]);
    const isTaken = await askAt(container.querySelector("[data-key=b]"));

    expect({
        isTaken,
        titles: listed(),
        marked: document.querySelector("[data-menu-open]"),
    }).toEqual({ isTaken: true, titles: [], marked: null });
});

test("leave the browser menu in fields", async () => {
    const { container } = drawNotes();

    expect({
        field: await askAt(container.querySelector("input")),
        page: await askAt(container.querySelector("main")),
    }).toEqual({ field: false, page: false });
});

test("offer the page's actions where nothing else acts", async () => {
    // handle two of the page's actions beside the notes', then ask on the page and on a note
    const { container, actions, ran } = drawNotes();
    const record = (name: string) => ({ run: () => void ran.push([name]) });
    onTestFinished(actions.handle(palette, record("palette")));
    onTestFinished(actions.handle(reload, record("reload")));
    flush();
    const isTaken = await askAt(container.querySelector("main"));
    const titles = listed();
    const isSearched = document.querySelector("[data-slot=menu-search]") !== null;
    document.querySelector<HTMLElement>("[data-menu-item]")?.click();
    await wait(0);
    flush();
    await askAt(container.querySelector("[data-key=a]"));

    expect({ isTaken, isSearched, titles, ran, note: listed()[0] }).toEqual({
        isTaken: true,
        isSearched: false,
        titles: ["Reload", "Command palette"],
        ran: [["reload"]],
        note: "Open",
    });
});

test("leave a click in a mounted view to that view", async () => {
    // handle an action of the page, then ask inside a view mounted in it
    const { container, actions } = drawNotes();
    onTestFinished(actions.handle(reload, { run: () => undefined }));
    flush();
    const mounted = document.createElement("div");
    const closing = new AbortController();
    onTestFinished(() => closing.abort());
    actions.adopt(mounted, {}, closing.signal);
    const row = document.createElement("p");
    mounted.append(row);
    present(container.querySelector("main"), "the page").append(mounted);

    expect({ isTaken: await askAt(row), titles: listed() }).toEqual({ isTaken: false, titles: [] });
});

test("leave a click outside a mounted view to the page", async () => {
    // render the menu of a view beside an element of its page
    stubPopovers();
    const page = new ActionRegistry();
    const view = document.createElement("div");
    const beside = document.createElement("div");
    document.body.append(view, beside);
    onTestFinished(() => void [view.remove(), beside.remove()]);
    const closing = new AbortController();
    onTestFinished(() => closing.abort());
    const actions = page.adopt(view, {}, closing.signal);
    actions.offer(reload);
    actions.handle(reload, { run: () => undefined });
    render(() => <ActionMenu />, { actions });
    flush();

    expect([await askAt(view), await askAt(beside)]).toEqual([true, false]);
});

test("list the actions of a part that takes no focus", async () => {
    // press the second note's text, once neither it nor the note takes the focus
    const { container } = drawNotes();
    const note = present(container.querySelectorAll("li")[1], "the second note");
    note.removeAttribute("tabindex");
    const words = document.createElement("span");
    note.append(words);

    expect({ isTaken: await askAt(words), titles: listed() }).toEqual({
        isTaken: true,
        titles: ["Open", "Move", "Paint", "Schedule", "Duplicate", "Delete"],
    });
});

test("open under the current item", async () => {
    // run the action at the first note
    const { container, actions, ran } = drawNotes();
    const first = container.querySelector("[data-key=a]");
    await actions.run(openMenu, first);
    await wait(0);
    flush();
    const titles = listed();
    document.querySelector<HTMLElement>("[data-menu-item]")?.click();
    await wait(0);

    expect({ titles: titles[0], ran }).toEqual({
        titles: "Open",
        ran: [["open", { items: ["a"] }]],
    });
});

test("open under a focused link in the current item", async () => {
    // focus a link in the first note, then run the action at the note
    const { container, actions } = drawNotes();
    const first = present(container.querySelector("[data-key=a]"), "the first note");
    const link = document.createElement("a");
    link.href = "#note";
    first.append(link);
    link.focus();
    await actions.run(openMenu, first);
    await wait(0);
    flush();

    expect(link.hasAttribute("data-menu-open")).toBe(true);
});

test("run an item action with the day picked in its submenu", async () => {
    // open the due submenu at the first note, on the day the note has
    const { container, ran } = drawNotes();
    await askAt(container.querySelector("[data-key=a]"));
    const due = [...document.querySelectorAll<HTMLElement>("[data-menu-item]")].find(
        (item) => titleOf(item) === "Schedule",
    );
    due?.click();
    await wait(0);
    flush();

    // pick the tenth
    [...document.querySelectorAll<HTMLButtonElement>("button")]
        .find(
            (button) =>
                button.getAttribute("aria-label")?.startsWith("Thursday, December 10") === true,
        )
        ?.click();
    await wait(0);
    flush();

    expect(ran).toEqual([["schedule", { items: ["a"], due: "2026-12-10" }]]);
});

/** Describe a menu's entry that runs as it is. */
function entry(name: string, fields: Partial<MenuEntry> = {}): MenuEntry {
    return {
        action: { packageId: openMenu.package.id, name: DeclarationName.parse(name) },
        title: name,
        icon: null,
        shortcut: null,
        isDestructive: false,
        isRemoval: false,
        isRestoration: false,
        origin: { kind: "engine" },
        isEnabled: true,
        state: { kind: "run" },
        ...fields,
    };
}

test("fold actions without keys", async () => {
    // list a keyed, a removal, two properties, an app's, the menu's own and twenty plain actions
    stubPopovers();
    const arrange = defineAction({ name: "arrange", title: t`Arrange`, icon: "circle" });
    const { container } = render(() => {
        const plain = Array.from({ length: 20 }, (_, index) => entry(`plain${String(index)}`));
        const entries = [
            entry("copy", { shortcut: "mod+l" }),
            entry("arrange", { title: "Arrange", action: arrange.reference }),
            entry("setPriority", {
                title: "Change priority",
                origin: { kind: "property", label: "priority", index: 1 },
            }),
            ...plain,
            entry("setStatus", {
                title: "Change status",
                origin: { kind: "property", label: "status", index: 0 },
            }),
            entry("markDuplicate", { title: "Mark as duplicate", origin: { kind: "app" } }),
            entry("archive", { isRemoval: true }),
            entry("erase", { isRemoval: true, isDestructive: true }),
            entry("share", { action: relationship.action("create").reference }),
            entry("restore", { isRestoration: true }),
        ];
        const source: MenuSource = {
            entries: () => entries,
            follow: () => ({ choices: () => [], values: () => [], shortcut: () => null }),
            run: () => undefined,
            preview: () => undefined,
            create: async () => await Promise.resolve(undefined),
            command: async () => await Promise.resolve(""),
        };

        return (
            <MenuAutocomplete>
                <DropdownMenu defaultOpen>
                    <DropdownMenuTrigger>Note</DropdownMenuTrigger>
                    <DropdownMenuContent>
                        <MenuEntryList source={source} main={[arrange]} />
                    </DropdownMenuContent>
                </DropdownMenu>
            </MenuAutocomplete>
        );
    });
    flush();
    const shown = () =>
        [...container.querySelectorAll<HTMLElement>("[data-menu-item]:not([hidden])")].map((each) =>
            titleOf(each),
        );
    const folded = shown();
    const search = (text: string) => {
        const input = container.querySelector("input");
        if (input !== null) {
            input.value = text;
            input.dispatchEvent(new InputEvent("input", { bubbles: true }));
        }
        flush();

        return shown();
    };

    // expect the properties by their labels in their type's order, and whole titles to a search
    expect({ folded, plain: search("plain19"), property: search("status") }).toEqual({
        folded: [
            "share",
            "Mark as duplicate",
            "copy",
            "Arrange",
            "More",
            "status",
            "priority",
            "restore",
            "archive",
        ],
        plain: ["plain19"],
        property: ["Change status"],
    });
});

test("enable an entry in its place", () => {
    // open a menu whose second entry has nothing to pick yet
    const bare = entry("untag", { title: "Remove tag", isEnabled: false });
    const [entries, setEntries] = createSignal<readonly MenuEntry[]>([
        entry("rename", { title: "Rename" }),
        bare,
        entry("archive", { title: "Archive", isRemoval: true }),
    ]);
    const ran: string[] = [];
    stubPopovers();
    const { container } = render(() => {
        const source: MenuSource = {
            entries,
            follow: () => ({ choices: () => [], values: () => [], shortcut: () => null }),
            run: ({ title }) => void ran.push(title),
            preview: () => undefined,
            create: async () => await Promise.resolve(undefined),
            command: async () => await Promise.resolve(""),
        };

        return (
            <MenuAutocomplete>
                <DropdownMenu defaultOpen>
                    <DropdownMenuTrigger>Note</DropdownMenuTrigger>
                    <DropdownMenuContent>
                        <MenuEntryList source={source} />
                    </DropdownMenuContent>
                </DropdownMenu>
            </MenuAutocomplete>
        );
    });
    flush();
    const find = () => [...container.querySelectorAll<HTMLElement>("[data-menu-item]")];
    const read = () =>
        find().map((item) => [titleOf(item), item.getAttribute("aria-disabled") === "true"]);
    const elements = find();
    const before = read();

    // press it while disabled, then once it has something to pick
    elements[1]?.click();
    const pressed = [...ran];
    setEntries((all) => all.map((each) => (each === bare ? { ...bare, isEnabled: true } : each)));
    flush();
    const after = read();
    const isSame = find().every((item, index) => item === elements[index]);
    elements[1]?.click();

    expect({ before, pressed, after, isSame, ran }).toEqual({
        before: [
            ["Rename", false],
            ["Remove tag", true],
            ["Archive", false],
        ],
        pressed: [],
        after: [
            ["Rename", false],
            ["Remove tag", false],
            ["Archive", false],
        ],
        isSame: true,
        ran: ["Remove tag"],
    });
});

test("list a bar's keyed action, main properties and another choice, then archive and delete", () => {
    // list the actions as a menu does, in another order and with one on a single note
    const actions: readonly Action[] = [
        chore.action("delete"),
        chore.action("unarchive"),
        chore.action("archive"),
        ...["room", "size", "effort", "mood", "status", "title"].map((name) => chore.setter(name)),
        openItem,
        connect,
        stamp,
        sweep,
        finish,
    ];
    const keys = new Map<Action, string>([
        [sweep, "e"],
        [finish, "f"],
        [stamp, "m"],
    ]);
    const entries = actions.map((action): MenuEntry => {
        const picked = action.inputs.find((input) => input !== action.target);

        return {
            action: action.reference,
            title: action.name,
            icon: null,
            shortcut: keys.get(action) ?? null,
            isDestructive: false,
            isRemoval: action.isRemoval,
            isRestoration: action.call?.isRestoration === true,
            isEnabled: true,
            origin: { kind: action === sweep || action === finish ? "app" : "engine" },
            state:
                picked === undefined
                    ? { kind: "run" }
                    : action === stamp
                      ? { kind: "enter", input: picked.describe() }
                      : {
                            kind: "pick",
                            input: picked.describe(),
                            isRepeated: false,
                            creation: null,
                        },
        };
    });

    expect(mainActions(entries, actions).map(({ name }) => name)).toEqual([
        "chore.sweep",
        "chore.setStatus",
        "chore.setEffort",
        "chore.setSize",
        "stamp",
        "chore.unarchive",
        "chore.archive",
        "chore.delete",
    ]);
});
