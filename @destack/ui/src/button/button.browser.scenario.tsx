import { defineScenario } from "@destack/scenario";
import { viewInteraction } from "@destack/view/scenario";
import { Button } from "./button.tsx";

/** A save button whose action runs, its spinner showing after the kit's loading delay. */
export const buttonLoading = defineScenario({
    of: Button,
    interaction: viewInteraction,
    name: "loading",
    render: (properties) => <Button {...properties}>Save</Button>,
    when: [
        {
            set: { loading: true },
            // switch the label to the spinner after the loading delay, in full color
            then: [
                { style: "opacity", of: { css: "[data-slot=button]" }, is: "1" },
                {
                    style: "animation-delay",
                    of: { css: "[data-slot=button] > span:first-child" },
                    is: "0.3s",
                },
                {
                    style: "animation-delay",
                    of: { css: "[data-slot=button] > span:last-child" },
                    is: "0.3s",
                },
            ],
        },
    ],
});
