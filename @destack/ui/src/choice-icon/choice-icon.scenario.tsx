import { t } from "@destack/locale";
import { defineScenario } from "@destack/scenario";
import { Cluster } from "../cluster/index.ts";
import { ChoiceIcon } from "./choice-icon.tsx";

/** A task's states: one with an icon, one with a color, one with neither. */
export const choiceIconStates = defineScenario({
    of: ChoiceIcon,
    name: "states",
    description: t`A task's states: one with an icon, one with a color, one with neither.`,
    render: () => (
        <Cluster space="3">
            <ChoiceIcon
                choice={{ value: "started", title: "Started", icon: { icon: "circle-half" } }}
            />
            <ChoiceIcon choice={{ value: "blocked", title: "Blocked", color: "red" }} />
            <ChoiceIcon choice={{ value: "other", title: "Other" }} />
        </Cluster>
    ),
});
