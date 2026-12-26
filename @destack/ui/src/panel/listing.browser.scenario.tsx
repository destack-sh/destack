import { defineScenario } from "@destack/scenario";
import { type JSX, LayoutCatalog, LayoutQuery, Outlet, useClient } from "@destack/view";
import { defineRoutes, defineView } from "@destack/view/declare";
import { viewInteraction } from "@destack/view/scenario";
import { FrameContext } from "../frame/context.ts";
import { ObjectLayoutTitle } from "../object-layout/phase.tsx";
import { term } from "../test/term.ts";
import { wiki } from "../test/wiki.ts";
import { PanelNavigation } from "./navigation.tsx";

/** The terms' route, whose layouts are places. */
const termRoutes = defineRoutes(term, {
    list: async () => ({ default: Terms }),
    layouts: "places",
});

/** A wiki whose sidebar lists the layouts of its terms. */
const dictionary = defineView({
    name: "dictionary",
    title: wiki.title,
    objects: wiki.objects,
    routes: [termRoutes.list],
    component: async () => ({ default: () => <Outlet view={dictionary} /> }),
});

/** The sidebar's rows. */
const ROWS = { css: "[data-slot=panel-menu-item] a" } as const;

/** The row of the place shown. */
const CURRENT = { css: "[data-slot=panel-menu-item] [aria-current=page]" } as const;

/** List a type's layouts as places, the first shown. */
export const panelMenuListingPlaces = defineScenario({
    of: dictionary,
    interaction: viewInteraction,
    name: "places",
    parameters: {},
    when: [{ set: { path: "/terms" } }],
    then: [
        { texts: ROWS, is: ["All terms", "Proposed"] },
        { texts: CURRENT, is: ["All terms"] },
        { texts: { role: "heading" }, is: ["All terms"] },
    ],
});

/** Show the place picked. */
export const panelMenuListingPick = defineScenario({
    of: dictionary,
    interaction: viewInteraction,
    name: "pickPlace",
    from: panelMenuListingPlaces,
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

/** Mark the first place where the address picks a layout nobody saved. */
export const panelMenuListingUnlisted = defineScenario({
    of: dictionary,
    interaction: viewInteraction,
    name: "unlistedPlace",
    parameters: {},
    when: [{ set: { path: "/terms", query: { layout: "removed" } } }],
    then: [
        { texts: CURRENT, is: ["All terms"] },
        { texts: { role: "heading" }, is: ["All terms"] },
    ],
});

/** Render the terms' sidebar beside the title of the place shown. */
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
        </FrameContext>
    );
}
