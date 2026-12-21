import { defineScenario } from "@destack/scenario";
import { viewInteraction } from "@destack/view/scenario";
import { Icon } from "../icon/index.ts";
import { Rail, RailAction, RailContent, RailItem } from "./rail.tsx";

/** An open app beside a closed one, both filled with their apps' colors, and an action. */
export const railShownColor = defineScenario({
    of: Rail,
    interaction: viewInteraction,
    name: "shownColor",
    render: () => (
        <Rail aria-label="Apps">
            <RailContent>
                <RailItem aria-label="Tasks" color="blue" active>
                    <Icon icon="app/tasks" />
                </RailItem>
                <RailItem aria-label="Calendar" color="blue">
                    <Icon icon="app/calendar" />
                </RailItem>
                <RailAction aria-label="Add app">
                    <Icon icon="plus" />
                </RailAction>
            </RailContent>
        </Rail>
    ),
    then: [
        { style: "background-color", of: { css: "[aria-label=Tasks]" }, is: "rgb(0, 120, 214)" },
        { style: "background-color", of: { css: "[aria-label=Calendar]" }, is: "rgb(0, 120, 214)" },
        { style: "color", of: { css: "[aria-label=Tasks]" }, is: "rgb(255, 255, 255)" },
        {
            style: "background-color",
            of: { css: "[aria-label='Add app']" },
            is: "rgba(0, 0, 0, 0)",
        },
    ],
});
