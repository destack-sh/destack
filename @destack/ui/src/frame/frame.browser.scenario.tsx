import { t } from "@destack/locale";
import { defineScenario } from "@destack/scenario";
import { defineScreen, defineView, ScreensContext, ViewScreens } from "@destack/view/declare";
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

/** The view the frame shows, titled Notes. */
const notes = defineView({
    name: "notes",
    title: t.context("title")`Notes`,
    screens: [groceries],
    panels: [lists],
    component: async () => ({ default: () => null }),
});

/** The notes' screen and panel, loaded, drawing nothing while one waits or fails. */
const loaded = new ViewScreens(new Map([[groceries, Groceries]]), new Map([[lists, Lists]]), {
    loading: () => null,
    error: () => null,
});

/** An app's frame outside a shell: the view's title atop its start panel, and its screen beside. */
export const frameNotes = defineScenario({
    of: notes,
    interaction: viewInteraction,
    name: "notes",
    description: t`A frame with the view's title atop the sidebar and a screen beside it.`,
    layout: "fullscreen",
    render: () => (
        <ScreensContext value={loaded}>
            <Frame view={notes} />
        </ScreensContext>
    ),
    then: [
        { count: { text: "Milk, bread, apples" }, is: 1 },
        { count: { text: "Notes" }, is: 1 },
    ],
});
