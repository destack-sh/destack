import { t } from "@destack/locale";
import { defineAction } from "@destack/object";
import { defineScenario } from "@destack/scenario";
import { present } from "@destack/schema";
import {
    createSignal,
    handle,
    type JSX,
    Show,
    useClient,
    useQuery,
    ViewContent,
} from "@destack/view";
import { defineRoute, defineView } from "@destack/view/declare";
import { useShell } from "@destack/view/frame";
import { viewInteraction } from "@destack/view/scenario";
import { PanelContent } from "../panel/index.ts";
import { Button } from "../button/index.ts";
import { Popover, PopoverContent, PopoverTrigger } from "../popover/index.ts";
import { article } from "../test/wiki.ts";
import { FrameHeader, FrameRoot } from "./frame.tsx";
import { FrameObjectActions } from "./object.tsx";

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
            <Popover>
                <PopoverTrigger>Sort</PopoverTrigger>
                <PopoverContent>By name</PopoverContent>
            </Popover>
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

/** Open a popover beside its trigger in a panel as narrow as a phone, in a desktop's window. */
export const framePopover = defineScenario({
    of: notes,
    interaction: viewInteraction,
    name: "popover",
    layout: "fullscreen",
    render: () => <ViewContent view={notes} />,
    when: [
        {
            click: { role: "button", name: "Sort", within: { frame: "Navigation" } },
            then: [
                {
                    count: {
                        css: "[data-slot=popover-content]:popover-open:not([data-sheet])",
                        within: { frame: "Navigation" },
                    },
                    is: 1,
                },
            ],
        },
    ],
});

/** Close the panel over the notes on a phone by an Escape inside the panel's own frame. */
export const frameEscape = defineScenario({
    of: notes,
    interaction: viewInteraction,
    name: "escape",
    layout: "fullscreen",
    globals: { device: "phone" },
    render: () => <ViewContent view={notes} />,
    when: [
        {
            click: { role: "button", name: "Toggle sidebar" },
            then: [{ count: { css: "[data-slot=shell-start]:not([inert])" }, is: 1 }],
        },
        { click: { text: "Reading list", within: { frame: "Navigation" } } },
        {
            press: "Escape",
            then: [{ count: { css: "[data-slot=shell-start]:not([inert])" }, is: 0 }],
        },
    ],
});

/** Render the header of the space's first article, with an action of its type. */
function Article(): JSX.Element {
    const client = useClient({ article });
    const articles = useQuery(() => client.article.findMany());

    return (
        <Show when={articles()[0]}>
            {(row) => (
                <FrameHeader>
                    <FrameObjectActions object={article} row={row()}>
                        <Button size="sm">Publish</Button>
                    </FrameObjectActions>
                </FrameHeader>
            )}
        </Show>
    );
}

/** The view of the articles, its root the frame. */
const articles = defineView({
    name: "articles",
    title: t.context("title")`Notes`,
    objects: [article],
    routes: [
        defineRoute("/", {
            title: t.context("title")`Notes`,
            component: async () => ({ default: Article }),
        }),
    ],
    component: async () => ({ default: () => <FrameRoot view={articles} /> }),
});

/** The articles' root and its route loaded. */
await articles.preload();

/** An article's page in a frame, its type's action before those of every object. */
export const frameObject = defineScenario({
    of: articles,
    interaction: viewInteraction,
    name: "object",
    layout: "fullscreen",
    render: () => <ViewContent view={articles} />,
    when: [
        {
            call: "article.create",
            as: "owner",
            input: { title: "Roadmap" },
            then: [
                {
                    text: { css: "[data-slot=header-actions]" },
                    is: "Edited now by ExamplePublishShare",
                },
                { count: { role: "button", name: "Copy link" }, is: 1 },
                { count: { role: "button", name: "Favorite" }, is: 1 },
            ],
        },
    ],
});
