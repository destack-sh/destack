import { t } from "@destack/locale";
import type { ObjectView } from "@destack/object";
import { defineScenario } from "@destack/scenario";
import { createSignal } from "@destack/view";
import { ObjectViewPicker, ObjectViewTabs } from "./object-view.tsx";

/** The views of tasks: the person's own, the active ones, and all of them. */
const VIEWS: readonly ObjectView[] = [
    {
        name: "mine",
        title: t.context("title")`My tasks`,
        icon: "user-circle",
        layout: { kind: "list" },
    },
    {
        name: "active",
        title: t.context("title")`Active`,
        icon: "circle-half",
        layout: { kind: "list" },
    },
    { name: "all", title: t.context("title")`All tasks`, icon: "stack", layout: { kind: "list" } },
];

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
