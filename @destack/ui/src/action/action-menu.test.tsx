import { t } from "@destack/locale";
import { defineAction, field } from "@destack/object";
import { expect, test } from "@destack/test";
import { ActionRegistry, flush, onCleanup } from "@destack/view";
import { render, stubPopovers, wait } from "@destack/view/test";
import {
    duplicateItems,
    items,
    moveItems,
    openItem,
    openMenu,
    placeItems,
    removeItems,
    ActionMenu,
} from "./index.ts";

/** Set the color of notes. */
const paint = defineAction({
    name: "paint",
    title: t`Paint`,
    input: { items, color: field.enum(["red", "blue"]).labeled(t`Color`) },
});

/** Add a note, on nothing. */
const add = defineAction({ name: "add", title: t`Add note` });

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
function askAt(element: Element | null | undefined): boolean {
    const event = new MouseEvent("contextmenu", { bubbles: true, cancelable: true });
    element?.dispatchEvent(event);
    flush();

    return event.defaultPrevented;
}

/** List the titles of the open menu's items, the submenu's after it. */
function listed(): (string | undefined)[] {
    return [...document.querySelectorAll("[data-menu-item]")].map(
        (item) => item.firstChild?.textContent ?? undefined,
    );
}

test("run a grouped item action", async () => {
    // ask at the second note
    const { container, ran } = drawNotes();
    const isTaken = askAt(container.querySelector("[data-key=b]"));
    const titles = listed();
    const duplicate = [...document.querySelectorAll<HTMLElement>("[data-menu-item]")].find((item) =>
        item.textContent.startsWith("Duplicate"),
    );
    duplicate?.click();
    flush();

    // open the move submenu, which offers the directions the list takes, and move down
    askAt(container.querySelector("[data-key=b]"));
    const move = [...document.querySelectorAll<HTMLElement>("[data-menu-item]")].find(
        (item) => item.firstChild?.textContent === "Move",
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
        titles: ["Open", "Move", "Paint", "Duplicate", "Delete"],
        moves: ["UpShift+Alt+↑", "DownShift+Alt+↓"],
        ran: [
            ["duplicate", { items: ["b"] }],
            ["move", { items: ["b"], direction: "down" }],
        ],
    });
});

test("leave the browser menu in fields", () => {
    const { container } = drawNotes();

    expect({
        field: askAt(container.querySelector("input")),
        page: askAt(container.querySelector("main")),
    }).toEqual({ field: false, page: false });
});

test("open under the current item", async () => {
    // run the action at the first note
    const { container, actions, ran } = drawNotes();
    const first = container.querySelector("[data-key=a]");
    await actions.run(openMenu, first);
    flush();
    const titles = listed();
    document.querySelector<HTMLElement>("[data-menu-item]")?.click();
    await wait(0);

    expect({ titles: titles[0], ran }).toEqual({
        titles: "Open",
        ran: [["open", { items: ["a"] }]],
    });
});
