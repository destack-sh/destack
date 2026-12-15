import { t } from "@destack/locale";
import { defineScenario } from "@destack/scenario";
import { ViewContent } from "@destack/view";
import { defineScreen, defineView } from "@destack/view/declare";
import { viewInteraction } from "@destack/view/scenario";
import { PanelContent } from "../panel/index.ts";
import { FrameHeader, FrameRoot } from "./frame.tsx";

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
        <PanelContent>
            <p>Groceries</p>
            <p>Reading list</p>
        </PanelContent>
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
    component: async () => ({ default: () => <FrameRoot view={notes} /> }),
});

/** The notes' root, its screen and panel loaded. */
await notes.preload();

/** An app's frame outside a shell, its start panel and the default inspector beside its screen. */
export const frameNotes = defineScenario({
    of: notes,
    interaction: viewInteraction,
    name: "notes",
    description: t`A frame outside a shell, its start panel and the default inspector framed beside its screen.`,
    layout: "fullscreen",
    render: () => <ViewContent view={notes} />,
    then: [
        { count: { text: "Milk, bread, apples" }, is: 1 },
        { count: { role: "button", name: "Toggle sidebar" }, is: 1 },
        { count: { text: "Reading list", within: { frame: "Navigation" } }, is: 1 },
        { count: { css: "[data-slot=inspector]", within: { frame: "Inspector" } }, is: 1 },
        {
            count: { css: "[data-slot=inspector] [data-slot]", within: { frame: "Inspector" } },
            is: 0,
        },
    ],
});
