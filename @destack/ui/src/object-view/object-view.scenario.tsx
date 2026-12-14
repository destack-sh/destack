import { t } from "@destack/locale";
import type { ObjectView } from "@destack/object";
import { defineScenario } from "@destack/scenario";
import { createSignal } from "@destack/view";
import { viewInteraction } from "@destack/view/scenario";
import * as style from "@destack/style";
import { Button } from "../button/index.ts";
import { Icon } from "../icon/index.ts";
import { Header, HeaderActions, HeaderTitle } from "../header/index.ts";
import { ObjectViewPicker, ObjectViewTabs } from "./object-view.tsx";

/** The views of tasks: the person's own, the active ones, and all of them. */
const VIEWS: readonly ObjectView[] = [
    {
        name: "mine",
        title: t.context("title")`My tasks`,
        icon: "circle-user",
        layout: { kind: "list" },
    },
    {
        name: "active",
        title: t.context("title")`Active`,
        icon: "contrast",
        layout: { kind: "list" },
    },
    { name: "all", title: t.context("title")`All tasks`, icon: "layers", layout: { kind: "list" } },
];

/** More views of tasks than a narrow bar has room for. */
const MORE_VIEWS: readonly ObjectView[] = [
    ...VIEWS,
    {
        name: "backlog",
        title: t.context("title")`Backlog`,
        icon: "inbox",
        layout: { kind: "list" },
    },
    { name: "done", title: t.context("title")`Done`, icon: "check", layout: { kind: "list" } },
    {
        name: "board",
        title: t.context("title")`Board`,
        icon: "columns-3",
        layout: { kind: "list" },
    },
];

/** The styles of a narrow bar. */
const styles = style.create({
    narrow: { width: "30rem" },
});

/** The views of tasks as tabs, the active ones shown. */
export const objectViewTabs = defineScenario({
    of: ObjectViewTabs,
    name: "tabs",
    description: t`The views of tasks as tabs, the active ones shown.`,
    render: () => {
        const [view, setView] = createSignal("active");

        return <ObjectViewTabs views={VIEWS} value={view()} onValueChange={setView} />;
    },
});

/** Pick another view by its tab. */
export const objectViewTabsPick = defineScenario({
    of: ObjectViewTabs,
    interaction: viewInteraction,
    name: "pick",
    description: t`Pick another view by its tab.`,
    from: objectViewTabs,
    parameters: {},
    when: [
        {
            click: { role: "tab", name: "All tasks" },
            then: [{ name: { role: "tab", selected: true }, is: "All tasks" }],
        },
    ],
});

/** The views of tasks as a picker, for a section's heading. */
export const objectViewPicker = defineScenario({
    of: ObjectViewPicker,
    name: "picker",
    description: t`The views of tasks as a picker, for a section's heading.`,
    render: () => {
        const [view, setView] = createSignal("mine");

        return <ObjectViewPicker views={VIEWS} value={view()} onValueChange={setView} />;
    },
});

/** A narrow bar with a title, the views of tasks as tabs and three actions, the board shown. */
export const objectViewTabsNarrow = defineScenario({
    of: ObjectViewTabs,
    name: "narrow",
    description: t`A narrow bar with a title, the views of tasks as tabs and three actions, the board shown.`,
    render: () => {
        const [view, setView] = createSignal("board");

        return (
            <Header xstyle={styles.narrow}>
                <HeaderTitle>Tasks</HeaderTitle>
                <ObjectViewTabs views={MORE_VIEWS} value={view()} onValueChange={setView} />
                <HeaderActions>
                    <Button variant="ghost">
                        <Icon icon="funnel" />
                        Filter
                    </Button>
                    <Button variant="ghost">
                        <Icon icon="sliders-horizontal" />
                        Display
                    </Button>
                    <Button>
                        <Icon icon="plus" />
                        New task
                    </Button>
                </HeaderActions>
            </Header>
        );
    },
});
