import { expect, onTestFinished, test, vi } from "@destack/test";
import type { Choice } from "@destack/object";
import { present } from "@destack/schema";
import { createSignal, flush, type JSX } from "@destack/view";
import { focused, press, render, stubPopovers } from "@destack/view/test";
import { Autocomplete, AutocompleteInput } from "../autocomplete/index.ts";
import { DropdownMenu, DropdownMenuContent, DropdownMenuTrigger } from "../dropdown-menu/index.ts";
import { TOUCH } from "../interaction/index.ts";
import { mergeProperties } from "../render/index.ts";
import {
    Menu,
    MenuAutocomplete,
    MenuCheckboxItem,
    MenuChoiceCreate,
    MenuContent,
    MenuState,
    MenuEmpty,
    MenuItem,
    MenuMedia,
    MenuPick,
    MenuRadioGroup,
    MenuRadioItem,
    MenuSeparator,
    MenuSubTrigger,
    useMenuSearch,
} from "./index.ts";

/** The items of a test menu: two actions, a submenu and a disabled action. */
function Items(properties: { readonly onSelect: (name: string) => void }): JSX.Element {
    return (
        <>
            <MenuItem onSelect={() => properties.onSelect("Copy")}>Copy</MenuItem>
            <MenuItem onSelect={() => properties.onSelect("Paste")}>Paste</MenuItem>
            <Menu>
                <MenuSubTrigger>Move to</MenuSubTrigger>
                <MenuContent>
                    <MenuItem onSelect={() => properties.onSelect("Inbox")}>Inbox</MenuItem>
                    <MenuItem onSelect={() => properties.onSelect("Archive")}>Archive</MenuItem>
                </MenuContent>
            </Menu>
            <MenuItem disabled onSelect={() => properties.onSelect("Delete")}>
                Delete
            </MenuItem>
        </>
    );
}

/** Render a top menu around a trigger and its content, returning the container and the menu. */
function drawMenu(content: () => JSX.Element): readonly [HTMLElement, () => MenuState | undefined] {
    stubPopovers();
    let menu: MenuState | undefined;
    const { container } = render(() => {
        const state = new MenuState(null);
        menu = state;

        return (
            <Menu state={state}>
                <button
                    ref={(element) => state.setTrigger(element)}
                    onClick={() => state.open("first")}
                >
                    Note
                </button>
                <MenuContent>{content()}</MenuContent>
            </Menu>
        );
    });

    return [container, () => menu];
}

/** Open a menu from its trigger. */
function open(container: HTMLElement): void {
    container.querySelector("button")?.click();
    flush();
}

/** Send a moving mouse's pointer event to an element at a point. */
function send(element: Element | undefined, type: string, x: number, y: number): void {
    const event = new PointerEvent(type, {
        pointerType: "mouse",
        clientX: x,
        clientY: y,
        movementX: 1,
        bubbles: type === "pointermove",
    });
    element?.dispatchEvent(event);
    flush();
}

/** Press keys in turn, reading the focused element's text after each. */
function walk(keys: readonly string[]): string[] {
    return keys.map((key) => {
        press(key);
        flush();

        return focused();
    });
}

test("navigate items by keys", () => {
    const [container] = drawMenu(() => <Items onSelect={() => undefined} />);
    open(container);
    const first = focused();

    // disabled items are skipped and the arrows wrap
    expect([
        first,
        ...walk(["ArrowDown", "ArrowDown", "ArrowDown", "ArrowUp", "Home", "End", "p", "m"]),
    ]).toEqual([
        "Copy",
        "Paste",
        "Move to",
        "Copy",
        "Move to",
        "Copy",
        "Move to",
        "Paste",
        "Move to",
    ]);
});

/** Render a menu with a search, a separator and a note for no results. */
function SearchedMenu(properties: { readonly onSelect: (name: string) => void }): JSX.Element {
    const state = new MenuState(null, {}, useMenuSearch());

    return (
        <Menu state={state}>
            <button
                ref={(element) => state.setTrigger(element)}
                onClick={() => state.open("first")}
            >
                Note
            </button>
            <MenuContent>
                <AutocompleteInput aria-label="Search" />
                <Items onSelect={properties.onSelect} />
                <MenuSeparator />
                <MenuEmpty />
            </MenuContent>
        </Menu>
    );
}

test("wait for the exit motion of a shown menu alone", () => {
    // draw a closed menu, then open and close it
    const reads = vi.spyOn(Element.prototype, "getAnimations");
    onTestFinished(() => reads.mockRestore());
    const [container] = drawMenu(() => <Items onSelect={() => undefined} />);
    const drawn = reads.mock.calls.length;
    open(container);
    const opened = reads.mock.calls.length;
    press("Escape");
    flush();

    expect({ drawn, opened, closed: reads.mock.calls.length }).toEqual({
        drawn: 0,
        opened: 0,
        closed: 2,
    });
});

test("take the items off the page once the menu closed", async () => {
    // open and close it, then let its exit motion end
    const [container, menu] = drawMenu(() => <Items onSelect={() => undefined} />);
    open(container);
    const opened = menu()?.state.isPresent();
    press("Escape");
    flush();
    const closing = menu()?.state.isPresent();
    await vi.waitFor(() => expect(container.querySelectorAll("[role=menuitem]").length).toBe(0));

    // open it again with its items
    const closed = menu()?.state.isPresent();
    open(container);
    const items = [...container.querySelectorAll("[data-slot=menu-item]")];

    expect({ opened, closing, closed, items: items.map((item) => item.textContent) }).toEqual({
        opened: true,
        closing: true,
        closed: false,
        items: ["Copy", "Paste", "Delete"],
    });
});

test("leave a menu's search on touch screens", () => {
    // open a menu with a search by a finger
    stubPopovers();
    vi.spyOn(window, "matchMedia").mockImplementation((media) =>
        Object.assign(new EventTarget(), {
            matches: media === TOUCH,
            media,
            onchange: null,
            addListener: () => undefined,
            removeListener: () => undefined,
        }),
    );
    onTestFinished(() => void vi.restoreAllMocks());
    const { container } = render(() => (
        <MenuAutocomplete>
            <SearchedMenu onSelect={() => undefined} />
        </MenuAutocomplete>
    ));
    open(container);

    expect(document.activeElement?.getAttribute("data-slot")).toBe("menu-content");
});

test("filter items by a search and run the highlighted one", () => {
    // open the menu, which focuses its search
    const chosen: string[] = [];
    stubPopovers();
    const { container } = render(() => (
        <MenuAutocomplete>
            <SearchedMenu onSelect={(name) => chosen.push(name)} />
        </MenuAutocomplete>
    ));
    open(container);
    const document = container.ownerDocument;
    const input = present(document.querySelector("input"), "the search");
    const isInput = document.activeElement === input;

    // read the top menu's parts that show
    const shown = () =>
        [...document.querySelectorAll("[data-slot=menu-content] > :not([hidden], input)")]
            .filter((element) => element.closest("[popover] [popover]") === null)
            .map((element) => element.textContent);
    const type = (text: string) => {
        input.value = text;
        input.dispatchEvent(new InputEvent("input", { bubbles: true }));
        flush();
    };
    const all = shown();
    type("pa");
    const searched = shown();
    type("zz");
    const empty = shown();

    // move the highlight down from the first item and run it with Enter
    const highlighted = () =>
        document.getElementById(input.getAttribute("aria-activedescendant") ?? "")?.textContent;
    type("");
    const first = highlighted();
    press("ArrowDown");
    flush();
    const second = highlighted();
    press("Enter");
    flush();

    expect({ isInput, all, searched, empty, first, second, chosen }).toEqual({
        isInput: true,
        first: "Copy",
        second: "Paste",
        all: ["Copy", "Paste", "Move to", "Delete", ""],
        searched: ["Paste"],
        empty: ["No results"],
        chosen: ["Paste"],
    });
});

test("leave the page's search alone", () => {
    // open a menu without a search beside the page's field, and pick its second item by the keys
    const chosen: string[] = [];
    stubPopovers();
    const { container } = render(() => (
        <Autocomplete defaultValue="launch">
            <AutocompleteInput aria-label="Search" />
            <DropdownMenu>
                <DropdownMenuTrigger>Order</DropdownMenuTrigger>
                <DropdownMenuContent>
                    <Items onSelect={(name) => chosen.push(name)} />
                </DropdownMenuContent>
            </DropdownMenu>
        </Autocomplete>
    ));
    const input = present(container.querySelector("input"), "the field");
    const controls = input.getAttribute("aria-controls");
    present(container.querySelector("button"), "the trigger").click();
    flush();
    const items = [...container.querySelectorAll("[data-slot=menu-item]:not([hidden])")];
    const texts = items.slice(0, 2).map((item) => item.textContent);
    walk(["ArrowDown", "Enter"]);

    // expect every item to show, the pick to run, and the field to keep its text
    expect({ controls, texts, chosen, value: input.value }).toEqual({
        controls: null,
        texts: ["Copy", "Paste"],
        chosen: ["Paste"],
        value: "launch",
    });
});

test("offer to create a choice where a menu has none", async () => {
    // list the choices given, creating others
    const created: string[] = [];
    const draw = (choices: readonly Choice[]) => {
        const input = { choices: () => choices, values: () => [], shortcut: () => null };
        const [container] = drawMenu(() => (
            <MenuChoiceCreate
                title="New calendar"
                onCreate={async (title) => {
                    created.push(title);

                    return undefined;
                }}
            >
                <MenuPick
                    title="Calendar"
                    input={input}
                    isRepeated={false}
                    run={() => undefined}
                    preview={() => undefined}
                />
            </MenuChoiceCreate>
        ));
        open(container);

        return [...container.querySelectorAll<HTMLElement>("[role=menuitem]")];
    };
    const [item, ...others] = draw([]);
    item?.click();
    const listed = draw([{ value: "walks", title: "Walks" }]);

    expect({
        offered: [item, ...others].map((each) => each?.textContent),
        listed: listed.map((each) => each.textContent).filter((text) => text === "New calendar"),
        created,
    }).toEqual({ offered: ["New calendar"], listed: [], created: [""] });
});

test("open and close submenus", () => {
    const [container, menu] = drawMenu(() => <Items onSelect={() => undefined} />);
    open(container);
    const opened = walk(["End", "ArrowRight"]);
    const list = menu()?.list;
    const items = list?.collection
        .keys()
        .filter((key) => list.delegate.has(key))
        .map((key) => list.collection.text(key));
    const trigger = container.querySelector("[data-slot=menu-sub-trigger]");
    const controlled = document.getElementById(trigger?.getAttribute("aria-controls") ?? "");
    const controls = controlled?.textContent;
    const closed = walk(["ArrowLeft"]);
    const expanded = trigger?.getAttribute("aria-expanded");

    // expect the trigger to point at its submenu
    expect({ opened, items, controls, closed, expanded }).toEqual({
        opened: ["Move to", "Inbox"],
        controls: "InboxArchive",
        items: ["Copy", "Paste", "Move to"],
        closed: ["Move to"],
        expanded: "false",
    });
});

test("keep a submenu open as the pointer crosses closed triggers on its way", () => {
    const [container] = drawMenu(() => (
        <>
            <Menu>
                <MenuSubTrigger>Move to</MenuSubTrigger>
                <MenuContent>
                    <MenuItem>Inbox</MenuItem>
                </MenuContent>
            </Menu>
            <Menu>
                <MenuSubTrigger>Label</MenuSubTrigger>
                <MenuContent>
                    <MenuItem>Red</MenuItem>
                </MenuContent>
            </Menu>
            <MenuItem>Delete</MenuItem>
        </>
    ));
    open(container);
    walk(["ArrowRight"]);

    // lay out the triggers in a column, with the open submenu beside and below them
    const [move, label] = document.querySelectorAll<HTMLElement>("[data-slot=menu-sub-trigger]");
    const submenu = present(
        document.getElementById(move?.getAttribute("aria-controls") ?? ""),
        "the open submenu",
    );
    const remove = present(
        [...document.querySelectorAll<HTMLElement>("[role=menuitem]")].find(
            (each) => each.textContent === "Delete",
        ),
        "the delete item",
    );
    const boxes = new Map<HTMLElement | undefined, DOMRect>([
        [move, new DOMRect(0, 0, 100, 20)],
        [label, new DOMRect(0, 20, 100, 20)],
        [remove, new DOMRect(0, 40, 100, 20)],
        [submenu, new DOMRect(100, 0, 100, 200)],
    ]);
    for (const [element, box] of boxes) {
        present(element, "a laid out element").getBoundingClientRect = () => box;
    }

    // send the pointer down along the right edge, over the closed triggers, toward the submenu
    send(move, "pointerenter", 90, 10);
    send(move, "pointermove", 90, 10);
    send(move, "pointerleave", 95, 15);
    send(label, "pointerenter", 96, 25);
    send(label, "pointermove", 96, 25);
    send(label, "pointerleave", 97, 35);
    send(remove, "pointerenter", 98, 45);
    send(remove, "pointermove", 98, 45);
    const crossed = move?.getAttribute("aria-expanded");

    // leave the way, which runs the last hover
    send(remove, "pointermove", 10, 50);
    const left = move?.getAttribute("aria-expanded");

    // expect the submenu to stay open on the way, then to close for the item hovered last
    expect({ crossed, left, focused: focused() }).toEqual({
        crossed: "true",
        left: "false",
        focused: "Delete",
    });
});

test("count a sub trigger's media in the menu around it", () => {
    // give the trigger an icon and its submenu's rows none
    const [container] = drawMenu(() => (
        <Menu>
            <MenuSubTrigger>
                <MenuMedia>+</MenuMedia>
                Move to
            </MenuSubTrigger>
            <MenuContent>
                <MenuItem>Inbox</MenuItem>
            </MenuContent>
        </Menu>
    ));
    open(container);
    walk(["ArrowRight"]);
    const menus = [...document.querySelectorAll("[role=menu]")].map((menu) => [
        menu.textContent,
        menu.hasAttribute("data-media"),
    ]);

    // expect the room for media in the top menu only
    expect(menus).toEqual([
        ["+Move toInbox", true],
        ["Inbox", false],
    ]);
});

test("run an item and close", () => {
    // choose an item of the submenu
    const chosen: string[] = [];
    const [container, menu] = drawMenu(() => <Items onSelect={(name) => chosen.push(name)} />);
    open(container);
    walk(["End", "ArrowRight", "ArrowDown", "Enter"]);

    expect({ chosen, isOpen: menu()?.isOpen(), focused: focused() }).toEqual({
        chosen: ["Archive"],
        isOpen: false,
        focused: "Note",
    });
});

test("close after choosing a link that moves within the page", () => {
    // choose a link item that moves within the page
    const moves: string[] = [];
    const [container, menu] = drawMenu(() => (
        <MenuItem
            render={(item) => (
                <a
                    {...mergeProperties(item, {
                        href: "#settings",
                        onClick: (event: MouseEvent) => {
                            event.preventDefault();
                            moves.push("settings");
                        },
                    })}
                />
            )}
        >
            Settings
        </MenuItem>
    ));
    open(container);
    present(container.querySelector<HTMLElement>("[role=menuitem]"), "the link").click();
    flush();

    // expect the move and closed menus, despite the prevented navigation
    expect({ moves, isOpen: menu()?.isOpen() }).toEqual({ moves: ["settings"], isOpen: false });
});

test("ignore disabled items", () => {
    const chosen: string[] = [];
    const [container, menu] = drawMenu(() => (
        <>
            <MenuItem onSelect={(event) => event.preventDefault()}>Pin</MenuItem>
            <MenuItem disabled onSelect={() => chosen.push("Delete")}>
                Delete
            </MenuItem>
        </>
    ));
    open(container);
    for (const item of container.querySelectorAll<HTMLElement>("[role=menuitem]")) {
        item.click();
    }
    flush();

    expect({ chosen, isOpen: menu()?.isOpen() }).toEqual({ chosen: [], isOpen: true });
});

test("close on Escape and Tab", () => {
    const [container, menu] = drawMenu(() => <Items onSelect={() => undefined} />);
    open(container);
    const escaped = [...walk(["Escape"]), menu()?.isOpen()];
    open(container);
    press("Tab");
    flush();

    expect({ escaped, tabbed: menu()?.isOpen() }).toEqual({
        escaped: ["Note", false],
        tabbed: false,
    });
});

test("leave a kept menu whose element left the document", () => {
    // open the menu, and let a click release keep it
    const [container, menu] = drawMenu(() => <Items onSelect={() => undefined} />);
    open(container);
    const state = present(menu(), "the menu");
    state.release.await({ clientX: 0, clientY: 0, timeStamp: 0, view: window });
    document.dispatchEvent(new PointerEvent("pointerup", { clientX: 0, clientY: 0 }));
    const content = present(document.querySelector<HTMLElement>("[role=menu]"), "the menu element");

    // unmount its element, which the platform reports as closed
    content.remove();
    content.hidePopover();
    flush();

    expect(content.hasAttribute("data-popover-open")).toEqual(false);
});

test("check and select menu items", () => {
    const [isShown, setShown] = createSignal(false);
    const [sort, setSort] = createSignal<string | undefined>("title");
    const [container] = drawMenu(() => (
        <>
            <MenuCheckboxItem
                checked={isShown()}
                onCheckedChange={setShown}
                onSelect={(event) => event.preventDefault()}
            >
                Show archived
            </MenuCheckboxItem>
            <MenuRadioGroup value={sort()} onValueChange={setSort}>
                <MenuRadioItem value="title" onSelect={(event) => event.preventDefault()}>
                    Title
                </MenuRadioItem>
                <MenuRadioItem value="date" onSelect={(event) => event.preventDefault()}>
                    Date
                </MenuRadioItem>
            </MenuRadioGroup>
        </>
    ));
    open(container);
    for (const name of ["Show archived", "Date"]) {
        [...container.querySelectorAll<HTMLElement>("[data-menu-item]")]
            .find((item) => item.textContent === name)
            ?.click();
    }
    flush();
    const states = [...container.querySelectorAll("[aria-checked]")].map((item) =>
        item.getAttribute("aria-checked"),
    );

    expect({ states, isShown: isShown(), sort: sort() }).toEqual({
        states: ["true", "false", "true"],
        isShown: true,
        sort: "date",
    });
});

test("report no change for the checked radio item", () => {
    // open a menu whose radio group checks the title
    const changes: string[] = [];
    const [container] = drawMenu(() => (
        <MenuRadioGroup value="title" onValueChange={(value) => changes.push(value)}>
            <MenuRadioItem value="title" onSelect={(event) => event.preventDefault()}>
                Title
            </MenuRadioItem>
            <MenuRadioItem value="date" onSelect={(event) => event.preventDefault()}>
                Date
            </MenuRadioItem>
        </MenuRadioGroup>
    ));
    open(container);

    // select the checked item, then the other
    for (const name of ["Title", "Date"]) {
        [...container.querySelectorAll<HTMLElement>("[data-menu-item]")]
            .find((item) => item.textContent === name)
            ?.click();
    }
    flush();

    expect(changes).toEqual(["date"]);
});

test("preview the highlighted radio item's value until the highlight leaves the group", () => {
    // open a menu whose first item stands outside its radio group
    const previews: (string | undefined)[] = [];
    const [container] = drawMenu(() => (
        <>
            <MenuCheckboxItem checked={false}>Show archived</MenuCheckboxItem>
            <MenuRadioGroup value="title" onHighlightChange={(value) => previews.push(value)}>
                <MenuRadioItem value="title">Title</MenuRadioItem>
                <MenuRadioItem value="date">Date</MenuRadioItem>
            </MenuRadioGroup>
        </>
    ));
    open(container);

    // walk through both radio items, then back out of the group
    const walked = walk(["ArrowDown", "ArrowDown", "ArrowDown"]);

    // preview each radio item as it is highlighted, and none once the highlight leaves
    expect({ walked, previews }).toEqual({
        walked: ["Title", "Date", "Show archived"],
        previews: ["title", "date", undefined],
    });
});

test("run caller clicks on checkboxes", () => {
    const calls: string[] = [];
    const [container] = drawMenu(() => (
        <MenuCheckboxItem
            checked={false}
            onCheckedChange={() => calls.push("check")}
            onClick={() => calls.push("click")}
        >
            Wrap
        </MenuCheckboxItem>
    ));
    open(container);
    container.querySelector<HTMLElement>("[role=menuitemcheckbox]")?.click();
    flush();

    expect(calls.toSorted()).toEqual(["check", "click"]);
});
