import { defineScenario } from "@destack/scenario";
import { type JSX, LayoutCatalog, LayoutQuery, Outlet, useClient } from "@destack/view";
import { defineRoutes, defineView } from "@destack/view/declare";
import { viewInteraction } from "@destack/view/scenario";
import { FrameContext } from "../frame/context.ts";
import { ObjectLayoutTitle } from "../object-layout/phase.tsx";
import { term } from "../test/term.ts";
import { ActionDialog, ActionMenu } from "../action/index.ts";
import { article, note, wiki } from "../test/wiki.ts";
import { PanelNavigation } from "./navigation.tsx";

/** The terms' route. */
const termRoutes = defineRoutes(term, {
    list: async () => ({ default: Terms }),
});

/** A wiki whose sidebar lists the layouts of its terms. */
const dictionary = defineView({
    name: "dictionary",
    title: wiki.title,
    objects: [term, note, article, ...wiki.objects.filter((type) => type.package !== term.package)],
    routes: [termRoutes.list],
    component: async () => ({ default: () => <Outlet view={dictionary} /> }),
});

/** The sidebar's rows. */
const ROWS = { css: "[data-slot=panel-menu-sub-item] a" } as const;

/** The row of the place shown. */
const CURRENT = { css: "[data-slot=panel-menu-sub-item] [aria-current=page]" } as const;

/** List a type's layouts in the sidebar, the first shown. */
export const panelMenuListingLayouts = defineScenario({
    of: dictionary,
    interaction: viewInteraction,
    name: "layouts",
    parameters: {},
    when: [{ set: { path: "/terms" } }],
    then: [
        { texts: ROWS, is: ["All terms", "Proposed"] },
        { texts: CURRENT, is: ["All terms"] },
        { texts: { role: "heading" }, is: ["All terms"] },
    ],
});

/** Show the layout picked. */
export const panelMenuListingPick = defineScenario({
    of: dictionary,
    interaction: viewInteraction,
    name: "pickLayout",
    from: panelMenuListingLayouts,
    parameters: {},
    when: [
        {
            click: { role: "link", name: "Proposed" },
            then: [
                { texts: CURRENT, is: ["Proposed"] },
                { texts: { role: "heading" }, is: ["Proposed"] },
            ],
        },
    ],
});

/** Mark the first layout where the address picks a layout nobody saved. */
export const panelMenuListingUnlisted = defineScenario({
    of: dictionary,
    interaction: viewInteraction,
    name: "unlistedLayout",
    parameters: {},
    when: [{ set: { path: "/terms", query: { layout: "removed" } } }],
    then: [
        { texts: CURRENT, is: ["All terms"] },
        { texts: { role: "heading" }, is: ["All terms"] },
    ],
});

/** The button creating what the view opens at. */
const PLUS = { css: "[data-slot=panel-bar] [data-slot=action-button]" } as const;

/** The items of an open menu. */
const ITEMS = { role: "menuitem" } as const;

/** Create the first type the view lists on a click. */
export const panelCreateClick = defineScenario({
    of: dictionary,
    interaction: viewInteraction,
    name: "createClick",
    from: panelMenuListingLayouts,
    parameters: {},
    when: [
        {
            click: PLUS,
            then: [
                { count: { role: "dialog", name: "New term" }, is: 1 },
                { count: ITEMS, is: 0 },
            ],
        },
    ],
});

/** List all a person creates on a long press, whose release creates nothing. */
export const panelCreateLongPress = defineScenario({
    of: dictionary,
    interaction: viewInteraction,
    name: "createLongPress",
    from: panelMenuListingLayouts,
    parameters: {},
    when: [
        { pointerMove: PLUS },
        { pointerDown: {} },
        {
            wait: 500,
            then: [{ names: ITEMS, is: ["New term", "New note", "New article", "New session"] }],
        },
        {
            pointerUp: {},
            then: [
                { names: ITEMS, is: ["New term", "New note", "New article", "New session"] },
                { count: { role: "dialog" }, is: 0 },
            ],
        },
        {
            click: { role: "menuitem", name: "New note" },
            then: [{ count: { role: "dialog", name: "New note" }, is: 1 }],
        },
    ],
});

/** List all a person creates under a finger that stays. */
export const panelCreateTouch = defineScenario({
    of: dictionary,
    interaction: viewInteraction,
    name: "createTouch",
    from: panelMenuListingLayouts,
    globals: { pointer: "touch" },
    parameters: {},
    when: [
        { pointerMove: PLUS },
        { pointerDown: {} },
        { wait: 500 },
        {
            pointerUp: {},
            then: [
                { names: ITEMS, is: ["New term", "New note", "New article", "New session"] },
                { count: { role: "dialog" }, is: 0 },
            ],
        },
    ],
});

/** List all a person creates on a right click, and by the menu key. */
export const panelCreateMenu = defineScenario({
    of: dictionary,
    interaction: viewInteraction,
    name: "createMenu",
    from: panelMenuListingLayouts,
    parameters: {},
    when: [
        {
            click: PLUS,
            button: "secondary",
            then: [{ names: ITEMS, is: ["New term", "New note", "New article", "New session"] }],
        },
        { press: "Escape", then: [{ count: ITEMS, is: 0 }] },
        { focus: PLUS },
        {
            press: "Shift+F10",
            then: [{ names: ITEMS, is: ["New term", "New note", "New article", "New session"] }],
        },
    ],
});

/** Render the terms' sidebar beside the title of the layout shown. */
function Terms(): JSX.Element {
    // follow the terms by the layout the address picks
    const client = useClient({ term });
    const query = new LayoutQuery(client.term, {
        catalog: new LayoutCatalog(term),
        within: {},
    });

    return (
        <FrameContext value={dictionary}>
            <PanelNavigation />
            <h2>
                <ObjectLayoutTitle query={query} />
            </h2>
            <ActionMenu />
            <ActionDialog />
        </FrameContext>
    );
}
