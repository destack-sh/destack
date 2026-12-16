import { t } from "@destack/locale";
import type { ObjectView } from "@destack/object";
import { defineScenario } from "@destack/scenario";
import { createSignal } from "@destack/view";
import { viewInteraction } from "@destack/view/scenario";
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

/** The views of tasks as tabs, the active ones shown. */
export const objectViewTabsTaskViews = defineScenario({
    of: ObjectViewTabs,
    name: "taskViews",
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
    from: objectViewTabsTaskViews,
    parameters: {},
    when: [
        {
            click: { role: "tab", name: "All tasks" },
            then: [{ name: { role: "tab", selected: true }, is: "All tasks" }],
        },
    ],
});

/** The views of tasks as a picker, for a section's heading. */
export const objectViewPickerTaskViews = defineScenario({
    of: ObjectViewPicker,
    name: "taskViews",
    render: () => {
        const [view, setView] = createSignal("mine");

        return <ObjectViewPicker views={VIEWS} value={view()} onValueChange={setView} />;
    },
});
