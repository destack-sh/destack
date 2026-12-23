import { defineScenario } from "@destack/scenario";
import * as style from "@destack/style";
import { text } from "@destack/theme/text";
import { color, weight } from "@destack/theme/tokens.stylex";
import { createSignal, For, type JSX, useEntryState } from "@destack/view";
import { viewInteraction } from "@destack/view/scenario";
import type { TextBlock } from "@destack/object";
import { Button } from "../button/index.ts";
import { Text } from "../text/index.ts";
import { Header, HeaderTitle } from "../header/index.ts";
import { Glyph } from "../glyph/index.ts";
import {
    Page,
    PageAside,
    PageDescription,
    PageHeader,
    PageIcon,
    PageMain,
    PageTitle,
} from "./page.tsx";

/** The styles of the example: a framed screen, its title and its muted labels. */
const styles = style.create({
    screen: {
        display: "flex",
        flexDirection: "column",
        height: "28rem",
    },
    title: {
        margin: 0,
        fontWeight: weight.semibold,
    },
    label: {
        margin: 0,
        color: color.mutedForeground,
        fontWeight: weight.medium,
    },
});

/** An issue's page: what it says, with its properties beside it. */
export const pageIssue = defineScenario({
    of: Page,
    name: "issue",
    layout: "fullscreen",
    render: (properties) => (
        <div {...style.attrs(text.sm, styles.screen)}>
            <Header>
                <HeaderTitle>Fix the login redirect</HeaderTitle>
            </Header>
            <Page {...properties}>
                <PageMain>
                    <h1 {...style.attrs(text["2xl"], styles.title)}>Fix the login redirect</h1>
                    <p>People who sign in from a shared link land on the start page instead.</p>
                </PageMain>
                <PageAside>
                    <section>
                        <h3 {...style.attrs(styles.label)}>Status</h3>
                        <p>In progress</p>
                    </section>
                    <section>
                        <h3 {...style.attrs(styles.label)}>Assignee</h3>
                        <p>Ada</p>
                    </section>
                </PageAside>
            </Page>
        </div>
    ),
});

/** A project's page head: its icon, its name and what it delivers. */
export const pageProject = defineScenario({
    of: PageHeader,
    name: "project",
    layout: "fullscreen",
    render: (properties) => (
        <div {...style.attrs(text.sm, styles.screen)}>
            <Page>
                <PageMain>
                    <PageHeader {...properties}>
                        <PageIcon>
                            <Glyph glyph={{ icon: "rocket" }} size="xl" />
                        </PageIcon>
                        <PageTitle>Launch the new site</PageTitle>
                        <PageDescription>
                            Move the docs, the blog and the pricing page to the new design by
                            spring.
                        </PageDescription>
                    </PageHeader>
                </PageMain>
            </Page>
        </div>
    ),
});

/** A notebook's settings in a form-width column. */
export const pageMainNotebookSettings = defineScenario({
    of: PageMain,
    name: "notebookSettings",
    layout: "fullscreen",
    render: (properties) => (
        <div {...style.attrs(text.sm, styles.screen)}>
            <Page>
                <PageMain {...properties}>
                    <h1 {...style.attrs(text["2xl"], styles.title)}>Notebook</h1>
                    <p>Sort notes by when they last changed, and archive them after 30 days.</p>
                </PageMain>
            </Page>
        </div>
    ),
});

/** A long text: a heading, a toggle heading with one inside, then a last one. */
const CHAPTERS: readonly TextBlock[] = [
    chapter("first", 1, false, lines("first")),
    chapter("second", 1, true, [chapter("inside", 2, false, lines("inside"))]),
    chapter("last", 1, false, lines("last")),
];

/** A page that scrolls to a heading on a press, and tells the heading the person is at. */
export const pageScroll = defineScenario({
    of: Page,
    interaction: viewInteraction,
    name: "scroll",
    layout: "fullscreen",
    render: () => <Chapters />,
    when: [
        // scroll by the wheel, which tells where the page is
        { pointerMove: { css: "[data-slot=page-main]" } },
        { wheel: { deltaY: 300 }, then: [{ text: { role: "status" }, is: "first" }] },

        // scroll to a heading in a closed toggle, then on from there
        {
            click: { role: "button", name: "inside" },
            then: [{ count: { role: "heading", name: "inside" }, is: 1 }],
        },
        { pointerMove: { css: "[data-slot=page-main]" } },
        { wheel: { deltaY: 100 }, then: [{ text: { role: "status" }, is: "inside" }] },
        { wheel: { deltaY: -300 }, then: [{ text: { role: "status" }, is: "first" }] },
    ],
});

/** A page that scrolls to a heading once it arrives. */
export const pageScrollLate = defineScenario({
    of: Page,
    interaction: viewInteraction,
    name: "scrollLate",
    layout: "fullscreen",
    render: () => <Chapters />,
    when: [
        // ask for a heading that has not arrived, then let it arrive
        { click: { role: "button", name: "late" } },
        { pointerMove: { role: "button", name: "arrive" } },

        // scroll on, which tells where the page is
        { pointerMove: { css: "[data-slot=page-main]" } },
        { wheel: { deltaY: 100 }, then: [{ text: { role: "status" }, is: "late" }] },
    ],
});

/** A page that stays where a person scrolls before the heading arrives. */
export const pageScrollFirst = defineScenario({
    of: Page,
    interaction: viewInteraction,
    name: "scrollFirst",
    layout: "fullscreen",
    render: () => <Chapters />,
    when: [
        // ask for a heading that has not arrived, and scroll before it does
        { click: { role: "button", name: "late" } },
        { pointerMove: { css: "[data-slot=page-main]" } },
        { wheel: { deltaY: 300 }, then: [{ text: { role: "status" }, is: "first" }] },
        { pointerMove: { role: "button", name: "arrive" } },

        // scroll on, which tells where the page is
        { pointerMove: { css: "[data-slot=page-main]" } },
        { wheel: { deltaY: 100 }, then: [{ text: { role: "status" }, is: "first" }] },
    ],
});

/** Render a page of chapters under buttons that scroll to each, its last chapter arriving late. */
function Chapters(): JSX.Element {
    // follow the place the entry keeps, and whether the last chapter is there
    const entry = useEntryState();
    const [hasArrived, setArrived] = createSignal(false);
    const blocks = () =>
        hasArrived() ? [...CHAPTERS, chapter("late", 1, false, lines("late"))] : CHAPTERS;

    return (
        <div {...style.attrs(text.sm, styles.screen)}>
            <Header>
                <For each={["first", "inside", "last", "late"]}>
                    {(key) => (
                        <Button
                            onClick={() =>
                                entry.change({ scroll: { top: 0, anchor: { key, offset: 0 } } })
                            }
                        >
                            {key}
                        </Button>
                    )}
                </For>
                <Button onPointerEnter={() => setArrived(true)}>arrive</Button>
                <output>{entry.state().scroll?.anchor?.key ?? "none"}</output>
            </Header>
            <Page>
                <PageMain>
                    <Text blocks={blocks()} />
                </PageMain>
            </Page>
        </div>
    );
}

/** Build a heading with blocks in it. */
function chapter(
    key: string,
    level: number,
    isToggle: boolean,
    blocks: readonly TextBlock[],
): TextBlock {
    return { key, type: "heading", value: { level, isToggle }, spans: [{ text: key }], blocks };
}

/** Build paragraphs, more than a screen of them. */
function lines(key: string): readonly TextBlock[] {
    return Array.from({ length: 30 }, (_, index) => ({
        key: `${key}${String(index)}`,
        type: "paragraph",
        value: null,
        spans: [{ text: `Line ${String(index + 1)}` }],
        blocks: [],
    }));
}
