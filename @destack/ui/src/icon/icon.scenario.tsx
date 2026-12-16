import { defineScenario } from "@destack/scenario";
import { Icon } from "@destack/ui/icon";
import { Cluster } from "../cluster/index.ts";

/** A row of actions, each drawn as a labelled icon. */
export const iconActions = defineScenario({
    of: Icon,
    name: "actions",
    render: () => (
        <Cluster>
            <Icon icon="pencil" label="Edit" size="1.5em" />
            <Icon icon="copy" label="Copy" size="1.5em" />
            <Icon icon="trash" label="Delete" size="1.5em" />
        </Cluster>
    ),
});
