import { expect, test } from "@destack/test";
import { createSignal, flush, Show } from "@destack/view";
import {
    DropdownMenu,
    DropdownMenuCheckboxItem,
    DropdownMenuChoice,
    DropdownMenuContent,
    DropdownMenuItem,
    DropdownMenuMedia,
    DropdownMenuRadioGroup,
    DropdownMenuRadioItem,
    DropdownMenuSub,
    DropdownMenuSubContent,
    DropdownMenuSubTrigger,
    DropdownMenuTrigger,
} from "./index.ts";
import { render, stubPopovers } from "@destack/view/test";

/** Find the element of a container's first match, refusing none. */
function find(container: Element, selector: string): HTMLElement {
    const element = container.querySelector<HTMLElement>(selector);
    if (element === null) {
        throw new TypeError(`element matching '${selector}' not found`);
    }

    return element;
}

/** Open the submenu of a trigger by its key, as a person does. */
function openSubmenu(trigger: HTMLElement): void {
    trigger.focus();
    trigger.dispatchEvent(new KeyboardEvent("keydown", { key: "ArrowRight", bubbles: true }));
    flush();
}

test("check and select menu items", () => {
    stubPopovers();
    const [isShown, setShown] = createSignal(false);
    const [sort, setSort] = createSignal("title");
    const { container } = render(() => (
        <DropdownMenu defaultOpen>
            <DropdownMenuTrigger>View</DropdownMenuTrigger>
            <DropdownMenuContent>
                <DropdownMenuCheckboxItem checked={isShown()} onCheckedChange={setShown}>
                    Show archived
                </DropdownMenuCheckboxItem>
                <DropdownMenuRadioGroup value={sort()} onValueChange={setSort}>
                    <DropdownMenuRadioItem value="title">Title</DropdownMenuRadioItem>
                    <DropdownMenuRadioItem value="date">Date</DropdownMenuRadioItem>
                </DropdownMenuRadioGroup>
            </DropdownMenuContent>
        </DropdownMenu>
    ));
    find(container, "[role=menuitemcheckbox]").click();
    find(container, "[role=menuitemradio]:last-child").click();
    flush();
    const states = [...container.querySelectorAll("[aria-checked]")].map((item) =>
        item.getAttribute("aria-checked"),
    );
    expect(states).toEqual(["true", "false", "true"]);
});

test("label menus by trigger", () => {
    // open a note's menu and its submenu
    stubPopovers();
    const { container } = render(() => (
        <DropdownMenu defaultOpen>
            <DropdownMenuTrigger>Note</DropdownMenuTrigger>
            <DropdownMenuContent>
                <DropdownMenuSub>
                    <DropdownMenuSubTrigger>Move to</DropdownMenuSubTrigger>
                    <DropdownMenuSubContent>
                        <DropdownMenuItem>Trips</DropdownMenuItem>
                    </DropdownMenuSubContent>
                </DropdownMenuSub>
            </DropdownMenuContent>
        </DropdownMenu>
    ));
    openSubmenu(find(container, "[data-slot=dropdown-menu-sub-trigger]"));
    const named = [...container.querySelectorAll("[role=menu]")].map(
        (menu) => document.getElementById(menu.getAttribute("aria-labelledby") ?? "")?.textContent,
    );
    expect(named).toEqual(["Note", "Move to"]);
});

test("render an item as a link", () => {
    stubPopovers();
    const { container } = render(() => (
        <DropdownMenu defaultOpen>
            <DropdownMenuTrigger>Note</DropdownMenuTrigger>
            <DropdownMenuContent>
                <DropdownMenuItem render={(item) => <a href="#settings" {...item} />}>
                    Settings
                </DropdownMenuItem>
            </DropdownMenuContent>
        </DropdownMenu>
    ));
    const link = find(container, "a[role=menuitem]");
    link.click();
    flush();
    expect([
        link.getAttribute("href"),
        link.dataset["slot"],
        link.textContent,
        find(container, "[data-slot=dropdown-menu-trigger]").getAttribute("aria-expanded"),
    ]).toEqual(["#settings", "dropdown-menu-item", "Settings", "false"]);
});

/** Send a mouse event to an element at a point and a time in milliseconds. */
function point(type: string, element: Element, x: number, at: number): void {
    const event = new PointerEvent(type, {
        bubbles: true,
        cancelable: true,
        view: window,
        pointerType: "mouse",
        clientX: x,
        detail: type === "click" ? 1 : 0,
    });
    Object.defineProperty(event, "timeStamp", { value: at });
    element.dispatchEvent(event);
    flush();
}

test("choose by drag release", () => {
    // a menu of one action
    stubPopovers();
    const ran: string[] = [];
    const { container } = render(() => (
        <DropdownMenu>
            <DropdownMenuTrigger>Note</DropdownMenuTrigger>
            <DropdownMenuContent>
                <DropdownMenuItem onSelect={() => ran.push("rename")}>Rename</DropdownMenuItem>
            </DropdownMenuContent>
        </DropdownMenu>
    ));
    const trigger = find(container, "[data-slot=dropdown-menu-trigger]");
    const item = () => find(container, "[data-menu-item]");
    const isOpen = () => trigger.getAttribute("aria-expanded");
    const run = (at: () => Element, x: number, time: number): (string | null)[] => {
        // press the trigger and let go over a target the open menu shows, with the click of a press in place
        point("pointerdown", trigger, 0, 0);
        const pressed = isOpen();
        const target = at();
        point("pointerup", target, x, time);
        if (target === trigger) {
            point("click", trigger, x, time);
        }

        return [pressed, isOpen()];
    };

    expect({
        click: run(() => trigger, 0, 90),
        secondClick: run(() => trigger, 0, 90),
        drag: run(item, 40, 300),
        brief: run(item, 40, 100),
        close: run(() => trigger, 0, 90),
        outside: run(() => document.body, 400, 300),
        ran,
    }).toEqual({
        // a click leaves it open, the next one closes it
        click: ["true", "true"],
        secondClick: ["true", "false"],
        // a drag to the item chooses it, a press too brief for a drag leaves the menu open
        drag: ["true", "false"],
        brief: ["true", "true"],
        close: ["true", "false"],
        // a drag to nothing closes it
        outside: ["true", "false"],
        ran: ["rename"],
    });
});

test("reserve room for media in the menus whose own rows show some", () => {
    // show an icon in the submenu, and one in the menu that comes and goes
    stubPopovers();
    const [isRenaming, setRenaming] = createSignal(true);
    const { container } = render(() => (
        <DropdownMenu defaultOpen>
            <DropdownMenuTrigger>Note</DropdownMenuTrigger>
            <DropdownMenuContent>
                <DropdownMenuItem>
                    <Show when={isRenaming()}>
                        <DropdownMenuMedia>R</DropdownMenuMedia>
                    </Show>
                    Rename
                </DropdownMenuItem>
                <DropdownMenuSub>
                    <DropdownMenuSubTrigger>Move to</DropdownMenuSubTrigger>
                    <DropdownMenuSubContent>
                        <DropdownMenuItem>
                            <DropdownMenuMedia>T</DropdownMenuMedia>
                            Trips
                        </DropdownMenuItem>
                    </DropdownMenuSubContent>
                </DropdownMenuSub>
            </DropdownMenuContent>
        </DropdownMenu>
    ));
    openSubmenu(find(container, "[data-slot=dropdown-menu-sub-trigger]"));
    const marked = () =>
        [...container.querySelectorAll("[role=menu]")].map((menu) =>
            menu.hasAttribute("data-media"),
        );
    const before = marked();
    setRenaming(false);
    flush();

    // drop the menu's room once its own icon goes, the submenu's room staying
    expect({ before, after: marked() }).toEqual({ before: [true, true], after: [false, true] });
});

test("describe an item by the choice it shows, apart from its name", () => {
    stubPopovers();
    const { container } = render(() => (
        <DropdownMenu defaultOpen>
            <DropdownMenuTrigger>View</DropdownMenuTrigger>
            <DropdownMenuContent>
                <DropdownMenuSub>
                    <DropdownMenuSubTrigger>
                        Sort
                        <DropdownMenuChoice>Title</DropdownMenuChoice>
                    </DropdownMenuSubTrigger>
                    <DropdownMenuSubContent>
                        <DropdownMenuItem>Title</DropdownMenuItem>
                    </DropdownMenuSubContent>
                </DropdownMenuSub>
            </DropdownMenuContent>
        </DropdownMenu>
    ));
    const trigger = find(container, "[aria-haspopup=menu][role=menuitem]");
    const described = document.getElementById(trigger.getAttribute("aria-describedby") ?? "");

    // read the choice as the description, hidden from the trigger's own text
    expect({
        description: described?.textContent,
        isHidden: described?.getAttribute("aria-hidden"),
    }).toEqual({ description: "Title", isHidden: "true" });
});
