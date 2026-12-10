import { expect, test } from "@destack/test";
import { ActionRegistry, createSignal, flush, onCleanup } from "@destack/view";
import { ActionMenu, removeItems } from "../action/index.ts";
import {
    Tree,
    TreeItem,
    TreeItemActions,
    TreeItemGroup,
    TreeItemGuide,
    TreeItemLabel,
    TreeItemRow,
    TreeItemTitle,
    TreeItemToggle,
} from "./index.ts";
import { render, stubPopovers, wait } from "@destack/view/test";
import { treeWorkExpanded } from "./tree.scenario.tsx";

/** Render the selected Porto under Portugal under Trips, reading the items with the tab stop. */
function drawTabStops(isTripsExpanded: boolean, isPortugalExpanded: boolean): (string | null)[] {
    const { container } = render(() => (
        <Tree aria-label="Notebooks" defaultValue="porto">
            <TreeItem value="recipes">
                <TreeItemLabel>Recipes</TreeItemLabel>
            </TreeItem>
            <TreeItem value="trips" defaultExpanded={isTripsExpanded}>
                <TreeItemLabel>Trips</TreeItemLabel>
                <TreeItemGroup>
                    <TreeItem value="portugal" defaultExpanded={isPortugalExpanded}>
                        <TreeItemLabel>Portugal</TreeItemLabel>
                        <TreeItemGroup>
                            <TreeItem value="porto">
                                <TreeItemLabel>Porto</TreeItemLabel>
                            </TreeItem>
                        </TreeItemGroup>
                    </TreeItem>
                </TreeItemGroup>
            </TreeItem>
        </Tree>
    ));

    return [...container.querySelectorAll("[tabindex='0']")].map((item) =>
        item.getAttribute("data-value"),
    );
}

test("expose tree state", () => {
    const { container } = render(treeWorkExpanded);
    const items = [...container.querySelectorAll("[role=treeitem]")].map((item) =>
        [
            item.getAttribute("data-value"),
            item.getAttribute("aria-level"),
            item.getAttribute("aria-expanded"),
            item.getAttribute("tabindex"),
        ].join(" "),
    );
    expect(items).toEqual([
        "trips 1 false 0",
        "lisbon 2  -1",
        "porto 2  -1",
        "work 1 true -1",
        "plans 2  -1",
        "recipes 1  -1",
    ]);
    expect(container.querySelector("[role=group]")?.hasAttribute("hidden")).toBe(true);
});

test("tab stop at a visible ancestor", () => {
    // the outermost collapsed ancestor shows, and a fully expanded path shows the item itself
    expect([
        drawTabStops(true, false),
        drawTabStops(false, true),
        drawTabStops(true, true),
    ]).toEqual([["portugal"], ["trips"], ["porto"]]);
});

test("control expansion", () => {
    // render Trips expanded only while its owner says so
    const changes: boolean[] = [];
    const [isExpanded, setExpanded] = createSignal(false);
    const { container } = render(() => (
        <Tree aria-label="Notebooks">
            <TreeItem
                value="trips"
                expanded={isExpanded()}
                onExpandedChange={(expanded) => changes.push(expanded)}
            >
                <TreeItemLabel>Trips</TreeItemLabel>
                <TreeItemGroup>
                    <TreeItem value="porto">
                        <TreeItemLabel>Porto</TreeItemLabel>
                    </TreeItem>
                </TreeItemGroup>
            </TreeItem>
        </Tree>
    ));
    const trips = container.querySelector("[data-value=trips]");
    const expansion = () => trips?.getAttribute("aria-expanded");

    // toggle by the person, then by the owner
    trips?.querySelector<HTMLElement>("[data-slot=tree-item-row]")?.click();
    flush();
    const before = expansion();
    setExpanded(true);
    flush();
    expect([before, expansion(), changes]).toEqual(["false", "true", [true]]);
});

test("render items from parts", () => {
    const { container } = render(() => (
        <Tree aria-label="Notebooks">
            <TreeItem value="trips" defaultExpanded>
                <TreeItemLabel>Trips</TreeItemLabel>
                <TreeItemGroup>
                    <TreeItem value="porto">
                        <TreeItemRow>
                            <TreeItemGuide />
                            <TreeItemToggle />
                            <TreeItemTitle>
                                <em>Porto</em>
                            </TreeItemTitle>
                            <TreeItemActions>
                                <button type="button">Add</button>
                            </TreeItemActions>
                        </TreeItemRow>
                        <TreeItemGroup>
                            <TreeItem value="ribeira">
                                <TreeItemLabel>Ribeira</TreeItemLabel>
                            </TreeItem>
                        </TreeItemGroup>
                    </TreeItem>
                </TreeItemGroup>
            </TreeItem>
        </Tree>
    ));
    const rows = [...container.querySelectorAll("[data-slot=tree-item-row]")].map((row) =>
        [...row.children].map(
            (child) => child.getAttribute("data-slot") ?? child.tagName.toLowerCase(),
        ),
    );

    const names = [...container.querySelectorAll("[role=treeitem]")].map(
        (item) => document.getElementById(item.getAttribute("aria-labelledby") ?? "")?.textContent,
    );

    expect(rows).toEqual([
        ["tree-item-toggle", "tree-item-title"],
        ["tree-item-guide", "tree-item-toggle", "tree-item-title", "tree-item-actions"],
        ["tree-item-toggle", "tree-item-title"],
    ]);
    // name each item by its title alone, leaving its row's actions out
    expect(names).toEqual(["Trips", "Porto", "Ribeira"]);
});

test("run caller handlers", () => {
    const calls: string[] = [];
    const { container } = render(() => (
        <Tree aria-label="Files">
            <TreeItem
                value="plan"
                onClick={() => calls.push("click")}
                onKeyDown={() => calls.push("key")}
            >
                <TreeItemLabel>Plan</TreeItemLabel>
            </TreeItem>
        </Tree>
    ));
    flush();
    const item = container.querySelector<HTMLElement>("[role=treeitem]");
    item?.click();
    item?.dispatchEvent(new KeyboardEvent("keydown", { key: "x", bubbles: true }));
    flush();

    expect([calls, item?.getAttribute("aria-selected")]).toEqual([["click", "key"], "true"]);
});

test("act on the current item", async () => {
    // ask for a nested item's menu, and delete its parent by the key
    stubPopovers();
    const removed: unknown[] = [];
    const actions = new ActionRegistry();
    const { container } = render(
        () => {
            onCleanup(
                actions.handle(removeItems, { run: ({ values }) => void removed.push(values) }),
            );

            return (
                <>
                    <Tree aria-label="Notebooks">
                        <TreeItem value="trips" defaultExpanded>
                            <TreeItemLabel>Trips</TreeItemLabel>
                            <TreeItemGroup>
                                <TreeItem value="lisbon">
                                    <TreeItemLabel>Lisbon</TreeItemLabel>
                                </TreeItem>
                            </TreeItemGroup>
                        </TreeItem>
                    </Tree>
                    <ActionMenu />
                </>
            );
        },
        { actions },
    );
    flush();
    const lisbon = container.querySelector<HTMLElement>("[data-value=lisbon]");
    lisbon?.dispatchEvent(new MouseEvent("contextmenu", { bubbles: true, cancelable: true }));
    flush();
    const isMarked = lisbon?.hasAttribute("data-menu-open");
    document.querySelector<HTMLElement>("[role=menuitem]")?.click();
    flush();
    await wait(0);
    container
        .querySelector("[data-value=trips]")
        ?.dispatchEvent(
            new KeyboardEvent("keydown", { key: "Delete", bubbles: true, cancelable: true }),
        );
    await wait(0);

    expect({
        isMarked,
        isMarkedAfter: lisbon?.hasAttribute("data-menu-open"),
        removed,
    }).toEqual({
        isMarked: true,
        isMarkedAfter: false,
        removed: [{ items: ["lisbon"] }, { items: ["trips"] }],
    });
});
