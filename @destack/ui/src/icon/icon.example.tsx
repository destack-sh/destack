import copySimpleIcon from "@destack/icon/phosphor/copy-simple";
import pencilSimpleIcon from "@destack/icon/phosphor/pencil-simple";
import trashIcon from "@destack/icon/phosphor/trash";
import { t } from "@destack/locale";
import { defineScenario } from "@destack/package/declare";
import { Icon } from "@destack/ui/icon";
import { Cluster } from "../cluster/index.ts";

/** A row of actions, each drawn as a labelled icon. */
export const iconActions = defineScenario({
    of: Icon,
    name: "actions",
    description: t`Three actions as icons in the current text color, one bold.`,
    render: (properties) => (
        <Cluster>
            <Icon icon={pencilSimpleIcon} weight={properties.weight} label="Edit" size="1.5em" />
            <Icon icon={copySimpleIcon} weight={properties.weight} label="Copy" size="1.5em" />
            <Icon icon={trashIcon} weight="bold" label="Delete" size="1.5em" />
        </Cluster>
    ),
});
