import { t } from "@destack/locale";
import type { Layout } from "@destack/object";
import { defineScenario } from "@destack/scenario";
import { createSignal } from "@destack/view";
import { viewInteraction } from "@destack/view/scenario";
import { LayoutPicker, LayoutTabs } from "./layout.tsx";

/** The layouts of tasks: the person's own, the active ones, and all of them. */
const VIEWS: readonly Layout[] = [
    {
        name: "mine",
        title: t.context("title")`My tasks`,
        icon: "circle-user",
        display: { kind: "list" },
    },
    {
        name: "active",
        title: t.context("title")`Active`,
        icon: "contrast",
        display: { kind: "list" },
    },
    {
        name: "all",
        title: t.context("title")`All tasks`,
        icon: "layers",
        display: { kind: "list" },
    },
];

/** The layouts of tasks as tabs, the active ones shown. */
export const layoutTabsTaskViews = defineScenario({
    of: LayoutTabs,
    name: "taskViews",
    render: () => {
        const [layout, setView] = createSignal("active");

        return <LayoutTabs layouts={VIEWS} value={layout()} onValueChange={setView} />;
    },
});

/** Pick another layout by its tab. */
export const layoutTabsPick = defineScenario({
    of: LayoutTabs,
    interaction: viewInteraction,
    name: "pick",
    from: layoutTabsTaskViews,
    parameters: {},
    when: [
        {
            click: { role: "tab", name: "All tasks" },
            then: [{ name: { role: "tab", selected: true }, is: "All tasks" }],
        },
    ],
});

/** The layouts of tasks as a picker, for a section's heading. */
export const layoutPickerTaskViews = defineScenario({
    of: LayoutPicker,
    name: "taskViews",
    render: () => {
        const [layout, setView] = createSignal("mine");

        return <LayoutPicker layouts={VIEWS} value={layout()} onValueChange={setView} />;
    },
});
