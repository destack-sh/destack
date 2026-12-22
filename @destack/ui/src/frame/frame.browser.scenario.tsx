import { t } from "@destack/locale";
import { defineAction } from "@destack/object";
import { defineScenario } from "@destack/scenario";
import { present } from "@destack/schema";
import { createSignal, handle, ViewContent } from "@destack/view";
import { defineRoute, defineView } from "@destack/view/declare";
import { useShell } from "@destack/view/frame";
import { viewInteraction } from "@destack/view/scenario";
import { PanelContent } from "../panel/index.ts";
import { FrameHeader, FrameRoot } from "./frame.tsx";

/** Add an item to the list the person is on. */
const addItem = defineAction({
    name: "notes.addItem",
    title: t.context("action")`Add`,
    icon: "plus",
});

/** The groceries list, as the notes' one route, whose items take a new one. */
function Groceries() {
    const [items, setItems] = createSignal("Milk, bread, apples");

    return (
        <>
            <FrameHeader>Groceries</FrameHeader>
            <p ref={handle(addItem, { run: () => void setItems("Milk, bread, apples, tea") })}>
                <button type="button">{items()}</button>
            </p>
        </>
    );
}

/** The notes' lists, as their start panel, with a button adding an item to the list beside it. */
function Lists() {
    const shell = present(useShell(), "the shell around the panel");

    return (
        <PanelContent>
            <p>Groceries</p>
            <p>Reading list</p>
            <button type="button" onClick={() => shell.run(addItem.reference, {})}>
                Add tea
            </button>
        </PanelContent>
    );
}

/** The notes' route. */
const groceries = defineRoute("/", {
    title: t.context("title")`Groceries`,
    component: async () => ({ default: Groceries }),
});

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
    routes: [groceries],
    panels: [lists],
    component: async () => ({ default: () => <FrameRoot view={notes} /> }),
});

/** The notes' root, its route and panel loaded. */
await notes.preload();

/** An app's frame outside a shell, its start panel beside its route, the inspector folded. */
export const frameNotes = defineScenario({
    of: notes,
    interaction: viewInteraction,
    name: "notes",
    layout: "fullscreen",
    render: () => <ViewContent view={notes} />,
    then: [
        { count: { text: "Milk, bread, apples" }, is: 1 },
        { count: { role: "button", name: "Toggle sidebar" }, is: 1 },
        { count: { text: "Reading list", within: { frame: "Navigation" } }, is: 1 },
        { visible: { css: "[title=Inspector]" }, is: false },
    ],
});

/** Add an item from the panel to the list the person was on last. */
export const frameRun = defineScenario({
    of: notes,
    interaction: viewInteraction,
    name: "run",
    layout: "fullscreen",
    render: () => <ViewContent view={notes} />,
    when: [
        { click: { role: "button", name: "Milk, bread, apples" } },
        {
            click: { role: "button", name: "Add tea", within: { frame: "Navigation" } },
            then: [{ count: { role: "button", name: "Milk, bread, apples, tea" }, is: 1 }],
        },
    ],
});
