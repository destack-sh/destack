import { t } from "@destack/locale";
import { defineScenario } from "@destack/scenario";
import { ViewContent } from "@destack/view";
import { defineRoute, defineView } from "@destack/view/declare";
import { viewInteraction } from "@destack/view/scenario";
import { FrameHeader, FrameRoot } from "../frame/index.ts";
import { Icon } from "../icon/index.ts";
import {
    PanelContent,
    PanelMenuButton,
    PanelMenuNest,
    PanelMenuSub,
    PanelMenuSubButton,
    PanelMenuSubItem,
} from "./panel.tsx";
import { PanelMenuSortable, PanelMenuSortableHeader, PanelMenuSortableItem } from "./sortable.tsx";

/** The places of the notes, each an entry the person orders. */
const PLACES = [
    { name: "inbox", title: "Inbox", icon: "inbox" },
    { name: "notes", title: "Notes", icon: "notebook" },
    { name: "trash", title: "Trash", icon: "trash" },
] as const;

/** The notes' places, as their start panel. */
function Places() {
    return (
        <PanelContent>
            <PanelMenuSortable view={notes}>
                {PLACES.map((place) => (
                    <PanelMenuSortableItem name={place.name} title={place.title}>
                        <PanelMenuSortableHeader>
                            <PanelMenuButton href={`/${place.name}`} data-drag-face>
                                <Icon icon={place.icon} />
                                {place.title}
                            </PanelMenuButton>
                        </PanelMenuSortableHeader>
                        <PanelMenuNest>
                            <PanelMenuSub>
                                <PanelMenuSubItem>
                                    <PanelMenuSubButton href={`/${place.name}/first`}>
                                        {`First of ${place.title}`}
                                    </PanelMenuSubButton>
                                </PanelMenuSubItem>
                            </PanelMenuSub>
                        </PanelMenuNest>
                    </PanelMenuSortableItem>
                ))}
            </PanelMenuSortable>
        </PanelContent>
    );
}

/** The notes' route. */
const inbox = defineRoute("/", {
    title: t.context("title")`Inbox`,
    component: async () => ({ default: () => <FrameHeader>Inbox</FrameHeader> }),
});

/** The notes' start panel. */
const places = {
    name: "places",
    title: t.context("title")`Navigation`,
    region: "start",
    component: async () => ({ default: Places }),
} as const;

/** The view whose sidebar the person orders. */
const notes = defineView({
    name: "notes",
    title: t.context("title")`Notes`,
    routes: [inbox],
    panels: [places],
    component: async () => ({ default: () => <FrameRoot view={notes} /> }),
});

/** The notes' root, its route and panel loaded. */
await notes.preload();

/** The panel listing the notes' places. */
const NAVIGATION = { frame: "Navigation" } as const;

/** The panel's entries, in the order the person sees and reads them. */
const ENTRIES = {
    css: "[data-entry] > [data-slot=context-menu-trigger] > [data-slot=panel-menu-button]",
    within: NAVIGATION,
} as const;

/** Hide notes from the sidebar's menu, then show it again. */
export const panelMenuSortableHide = defineScenario({
    of: notes,
    interaction: viewInteraction,
    name: "hide",
    layout: "fullscreen",
    render: () => <ViewContent view={notes} />,
    when: [
        // uncheck notes in the menu on an entry
        { click: { role: "link", name: "Inbox", within: NAVIGATION }, button: "secondary" },
        {
            click: { role: "menuitemcheckbox", name: "Notes", within: NAVIGATION },
            then: [{ texts: ENTRIES, is: ["Inbox", "Trash"] }],
        },

        // check it again
        { click: { role: "link", name: "Inbox", within: NAVIGATION }, button: "secondary" },
        {
            click: { role: "menuitemcheckbox", name: "Notes", within: NAVIGATION },
            then: [{ texts: ENTRIES, is: ["Inbox", "Notes", "Trash"] }],
        },
    ],
});

/** Leave a right click under an entry to the menu of what is there. */
export const panelMenuSortableNested = defineScenario({
    of: notes,
    interaction: viewInteraction,
    name: "nested",
    layout: "fullscreen",
    render: () => <ViewContent view={notes} />,
    when: [
        // right-click a row nested under notes
        {
            click: { role: "link", name: "First of Notes", within: NAVIGATION },
            button: "secondary",
            then: [{ count: { role: "menuitemcheckbox", within: NAVIGATION }, is: 0 }],
        },
    ],
});

/** Drag trash above notes. */
export const panelMenuSortableOrder = defineScenario({
    of: notes,
    interaction: viewInteraction,
    name: "order",
    layout: "fullscreen",
    render: () => <ViewContent view={notes} />,
    when: [
        // drag trash onto the top of notes
        { pointerMove: { role: "link", name: "Trash", within: NAVIGATION } },
        { pointerDown: {} },
        {
            pointerMove: { role: "link", name: "Notes", within: NAVIGATION },
            position: { x: 40, y: 12 },
        },
        {
            pointerMove: { role: "link", name: "Notes", within: NAVIGATION },
            position: { x: 40, y: 4 },
        },
        { pointerUp: {}, then: [{ texts: ENTRIES, is: ["Inbox", "Trash", "Notes"] }] },

        // list them in the menu in the same order
        {
            click: { role: "link", name: "Inbox", within: NAVIGATION },
            button: "secondary",
            then: [
                {
                    texts: { role: "menuitemcheckbox", within: NAVIGATION },
                    is: ["Inbox", "Trash", "Notes"],
                },
            ],
        },
    ],
});
