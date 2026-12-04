import { t } from "@destack/locale";
import { defineScenario } from "@destack/scenario";
import type { JSX } from "@destack/view";
import { LinkItem, LinkList } from "./link-list.tsx";

/** Render a task's links: one it blocks, one blocking it, and one it relates to. */
function Links(): JSX.Element {
    return (
        <LinkList>
            <LinkItem
                title="Blocks"
                choice={{
                    value: "demo",
                    title: "Record the demo",
                    icon: { icon: "circle-half" },
                    color: "yellow",
                }}
                onClick={() => {}}
            />
            <LinkItem
                title="Blocked by"
                choice={{
                    value: "venue",
                    title: "Book the venue",
                    icon: { icon: "check-circle" },
                    color: "green",
                }}
                onClick={() => {}}
            />
            <LinkItem
                title="Related to"
                choice={{
                    value: "press",
                    title: "Answer the press list",
                    icon: { icon: "circle-dashed" },
                    color: "gray",
                }}
                onClick={() => {}}
            />
        </LinkList>
    );
}

/** A task's links, each under its kind as titled from the task. */
export const linkItemTask = defineScenario({
    of: LinkItem,
    name: "task",
    description: t`A task's links, each under its kind as titled from the task.`,
    layout: "padded",
    render: () => <Links />,
});
