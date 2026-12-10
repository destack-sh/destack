import copyIcon from "@destack/icon/core/copy";
import pencilIcon from "@destack/icon/core/pencil";
import trashIcon from "@destack/icon/core/trash";
import { t } from "@destack/locale";
import { defineScenario } from "@destack/scenario";
import { Icon } from "@destack/ui/icon";
import { Cluster } from "../cluster/index.ts";

/** A row of actions, each drawn as a labelled icon. */
export const iconActions = defineScenario({
    of: Icon,
    name: "actions",
    description: t`Three actions as icons in the current text color.`,
    render: () => (
        <Cluster>
            <Icon icon={pencilIcon} label="Edit" size="1.5em" />
            <Icon icon={copyIcon} label="Copy" size="1.5em" />
            <Icon icon={trashIcon} label="Delete" size="1.5em" />
        </Cluster>
    ),
});
