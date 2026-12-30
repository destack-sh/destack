import { testSimulation } from "@destack/test/world";
import { BrowserSimulation } from "@destack/environment/browser/simulation";
import { t } from "@destack/locale";
import { defineAction } from "@destack/object";
import { expect, test } from "@destack/test";
import { present } from "@destack/schema";
import { ActionRegistry, flush, onCleanup, useActions } from "@destack/view";
import { render, stubPopovers } from "@destack/view/test";
import { MenuAction } from "../action/index.ts";
import { ContextMenu, ContextMenuContent, ContextMenuTrigger } from "./index.ts";

/** Open what the person is on. */
const open = defineAction({ name: "open", title: t`Open`, icon: "circle" });

test("act on the menu's element", () => {
    // right-click the second of two rows, and its text
    stubPopovers();
    const ran: (string | null | undefined)[] = [];
    const { container } = render(
        () => {
            const actions = useActions();
            onCleanup(actions.handle(open, { run: ({ element }) => void ran.push(element?.id) }));

            return (
                <ContextMenu>
                    <ContextMenuTrigger id="area">
                        <div id="first" tabindex={-1}>
                            One
                        </div>
                        <div id="second" tabindex={-1}>
                            <b>Two</b>
                        </div>
                        <i>Three</i>
                    </ContextMenuTrigger>
                    <ContextMenuContent>
                        <MenuAction action={open} />
                    </ContextMenuContent>
                </ContextMenu>
            );
        },
        { actions: new ActionRegistry() },
    );
    flush();
    for (const tag of ["b", "i"]) {
        container
            .querySelector(tag)
            ?.dispatchEvent(new MouseEvent("contextmenu", { bubbles: true, cancelable: true }));
        flush();
        document.querySelector<HTMLElement>("[role=menuitem]")?.click();
        flush();
    }

    expect(ran).toEqual(["second", "area"]);
});

test("open at the pointer", () => {
    // right-click the area at a point
    stubPopovers();
    const { container } = render(() => (
        <ContextMenu>
            <ContextMenuTrigger>Groceries</ContextMenuTrigger>
            <ContextMenuContent>
                <MenuAction action={open} />
            </ContextMenuContent>
        </ContextMenu>
    ));
    flush();
    const trigger = container.querySelector("[data-slot=context-menu-trigger]");
    trigger?.dispatchEvent(
        new MouseEvent("contextmenu", {
            bubbles: true,
            cancelable: true,
            clientX: 40,
            clientY: 120,
        }),
    );
    flush();

    // place the menu at that point
    expect(document.querySelector("[role=menu]")?.getAttribute("style")).toBe(
        "--x-left: 40px; --x-top: 120px;",
    );
});

test("open only the innermost menu", () => {
    // right-click a row's menu inside an area's menu
    stubPopovers();
    const { container } = render(() => (
        <ContextMenu>
            <ContextMenuTrigger>
                <ContextMenu>
                    <ContextMenuTrigger id="row">Groceries</ContextMenuTrigger>
                    <ContextMenuContent aria-label="Row">
                        <MenuAction action={open} />
                    </ContextMenuContent>
                </ContextMenu>
            </ContextMenuTrigger>
            <ContextMenuContent aria-label="Area">
                <MenuAction action={open} />
            </ContextMenuContent>
        </ContextMenu>
    ));
    flush();
    container
        .querySelector("#row")
        ?.dispatchEvent(new MouseEvent("contextmenu", { bubbles: true, cancelable: true }));
    flush();

    // open the row's menu alone
    const menus = [...document.querySelectorAll("[role=menu]")].filter((menu) =>
        menu.matches(":popover-open"),
    );
    expect(menus.map((menu) => menu.getAttribute("aria-label"))).toEqual(["Row"]);
});

/** Report whether a menu is open. */
function isOpen(): boolean {
    flush();

    return document.querySelector("[role=menu]")?.matches(":popover-open") ?? false;
}

test("click nothing as the finger that opened the menu lifts", async () => {
    // leave a finger on the area until its menu opens, then lift it
    stubPopovers();
    await using simulation = testSimulation();
    const { container } = render(
        () => (
            <ContextMenu>
                <ContextMenuTrigger>Groceries</ContextMenuTrigger>
                <ContextMenuContent>
                    <MenuAction action={open} />
                </ContextMenuContent>
            </ContextMenu>
        ),
        { environment: new BrowserSimulation(simulation).environment("tab") },
    );
    flush();
    const trigger = container.querySelector("[data-slot=context-menu-trigger]");
    trigger?.dispatchEvent(
        new PointerEvent("pointerdown", { bubbles: true, pointerType: "touch" }),
    );
    await simulation.jump(simulation.clock.now() + 500);

    // refuse the click of that lift alone
    const lifts = [1, 2].map(() => {
        const lift = new Event("touchend", { bubbles: true, cancelable: true });
        trigger?.dispatchEvent(lift);

        return lift.defaultPrevented;
    });
    expect([lifts, isOpen()]).toEqual([[true, false], true]);
});

test.each(["click", "auxclick", "touchend"])("stay open through the %s of its press", (end) => {
    // open a menu with the button down
    stubPopovers();
    const { container } = render(() => (
        <ContextMenu>
            <ContextMenuTrigger>Groceries</ContextMenuTrigger>
            <ContextMenuContent>
                <MenuAction action={open} />
            </ContextMenuContent>
        </ContextMenu>
    ));
    flush();
    const trigger = present(
        container.querySelector("[data-slot=context-menu-trigger]"),
        "the menu's area",
    );
    const options = { bubbles: true, cancelable: true, view: window };
    trigger.dispatchEvent(new PointerEvent("pointerdown", options));
    trigger.dispatchEvent(new MouseEvent("contextmenu", { ...options, buttons: 2 }));
    flush();
    const menu = present(document.querySelector("[role=menu]"), "the menu");

    // end a press as WebKit does: dismiss the popover, end the press, then send its toggle
    const release = (): boolean => {
        menu.removeAttribute("data-popover-open");
        trigger.dispatchEvent(new PointerEvent("pointerup", options));
        trigger.dispatchEvent(new Event(end, options));
        const newState = menu.hasAttribute("data-popover-open") ? "open" : "closed";
        menu.dispatchEvent(Object.assign(new Event("toggle"), { oldState: "open", newState }));
        flush();

        return menu.hasAttribute("data-popover-open");
    };
    const isFirstOpen = release();

    // press outside again
    trigger.dispatchEvent(new PointerEvent("pointerdown", options));
    const isSecondOpen = release();

    // expect the press that opened it to leave it open, and the next one to close it
    expect([isFirstOpen, isSecondOpen]).toEqual([true, false]);
});
