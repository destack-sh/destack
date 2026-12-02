import { t } from "@destack/locale";
import { defineScenario } from "@destack/package/declare";
import { Badge } from "../badge/index.ts";
import { Button } from "../button/index.ts";
import { Cluster } from "./cluster.tsx";

/** A note's tags in a row that wraps at narrow widths. */
export const clusterTags = defineScenario({
    of: Cluster,
    name: "tags",
    description: t`A note's tags in a row that wraps at narrow widths.`,
    render: (properties) => (
        <Cluster {...properties} render={(attributes) => <ul aria-label="Tags" {...attributes} />}>
            {["launch", "planning", "marketing", "q4", "waitlist"].map((tag) => (
                <li>
                    <Badge variant="soft" color="gray">
                        {tag}
                    </Badge>
                </li>
            ))}
        </Cluster>
    ),
    when: [
        {
            set: {
                space: "2",
            },
        },
    ],
});

/** A toolbar with a title on one end and actions on the other. */
export const clusterToolbar = defineScenario({
    of: Cluster,
    name: "toolbar",
    description: t`A toolbar with a title on one end and actions on the other.`,
    render: (properties) => (
        <Cluster {...properties}>
            <h2>Notes</h2>
            <Cluster space="2">
                <Button variant="ghost">Import</Button>
                <Button>New note</Button>
            </Cluster>
        </Cluster>
    ),
    when: [
        {
            set: {
                justify: "between",
            },
        },
    ],
});
