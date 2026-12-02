import { t } from "@destack/locale";
import { defineScenario } from "@destack/package/declare";
import { Cluster } from "../cluster/index.ts";
import { Badge } from "./badge.tsx";

/** A note's state and its number of comments. */
export const badgeNoteState = defineScenario({
    of: Badge,
    name: "noteState",
    description: t`A note's state and its number of comments.`,
    render: (properties) => (
        <Cluster>
            Groceries
            <Badge {...properties}>Draft</Badge>
            <Badge>3 comments</Badge>
        </Cluster>
    ),
    when: [
        {
            set: {
                variant: "soft",
                color: "gray",
            },
        },
    ],
});

/** The tags of a task, each in its hue's tint. */
export const badgeTaskTags = defineScenario({
    of: Badge,
    name: "taskTags",
    description: t`The tags of a task, each in its hue's tint.`,
    render: (properties) => (
        <Cluster>
            <Badge {...properties}>Site</Badge>
            <Badge variant="soft" color="blue">
                Story
            </Badge>
            <Badge variant="soft" color="purple">
                Plan
            </Badge>
            <Badge variant="soft" color="red">
                At risk
            </Badge>
        </Cluster>
    ),
    when: [
        {
            set: {
                variant: "soft",
                color: "green",
            },
        },
    ],
});
