import { t } from "@destack/locale";
import { defineScenario } from "@destack/scenario";
import { loadView } from "@destack/view";
import { defineScreen, defineView } from "@destack/view/declare";
import { viewInteraction } from "@destack/view/scenario";
import { SidebarContent } from "../sidebar/index.ts";
import { Frame, FrameHeader } from "./frame.tsx";

/** The groceries list, as the notes' one screen. */
function Groceries() {
    return (
        <>
            <FrameHeader>Groceries</FrameHeader>
            <p>Milk, bread, apples</p>
        </>
    );
}

/** The notes' lists, as their start panel. */
function Lists() {
    return (
        <SidebarContent>
            <p>Groceries</p>
            <p>Reading list</p>
        </SidebarContent>
    );
}

/** The notes' screen. */
const groceries = defineScreen("/", { component: async () => ({ default: Groceries }) });

/** The notes' start panel. */
const lists = {
    name: "lists",
    title: t.context("title")`Navigation`,
    region: "start",
    component: async () => ({ default: Lists }),
} as const;

/** The view the frame shows, titled Notes, its root the frame. */
const notes = defineView({
    name: "notes",
    title: t.context("title")`Notes`,
    screens: [groceries],
    panels: [lists],
    component: async () => ({ default: () => <Frame view={notes} /> }),
});

/** The notes' root, its screen and panel loaded. */
const Notes = await loadView(notes);

/** An app's frame outside a shell: the view's title atop its start panel, and its screen beside. */
export const frameNotes = defineScenario({
    of: notes,
    interaction: viewInteraction,
    name: "notes",
    description: t`A frame with the view's title atop the sidebar and a screen beside it.`,
    layout: "fullscreen",
    render: () => <Notes />,
    then: [
        { count: { text: "Milk, bread, apples" }, is: 1 },
        { count: { text: "Notes" }, is: 1 },
    ],
});
