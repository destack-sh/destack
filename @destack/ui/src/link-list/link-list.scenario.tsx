import { ObjectPermalink } from "@destack/object";
import { defineScenario } from "@destack/scenario";
import type { JSX, LinkAttributes } from "@destack/view";
import { LinkItem, LinkList } from "./link-list.tsx";

/** A link to nowhere. */
const LINK: LinkAttributes = {
    href: "#",
    [ObjectPermalink.attribute]: undefined,
    onClick: (event) => event.preventDefault(),
};

/** Render a task's links: one it blocks, one blocking it, and one it relates to. */
function Links(): JSX.Element {
    return (
        <LinkList>
            <LinkItem
                title="Blocks"
                choice={{
                    value: "demo",
                    title: "Record the demo",
                    icon: { icon: "contrast" },
                    color: "yellow",
                }}
                link={LINK}
            />
            <LinkItem
                title="Blocked by"
                choice={{
                    value: "venue",
                    title: "Book the venue",
                    icon: { icon: "circle-check" },
                    color: "green",
                }}
                link={LINK}
            />
            <LinkItem
                title="Related to"
                choice={{
                    value: "press",
                    title: "Answer the press list",
                    icon: { icon: "circle-dashed" },
                    color: "gray",
                }}
                link={LINK}
            />
        </LinkList>
    );
}

/** A task's links, each under its kind as titled from the task. */
export const linkItemTask = defineScenario({
    of: LinkItem,
    name: "task",
    layout: "padded",
    render: () => <Links />,
});
