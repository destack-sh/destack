import { defineScenario } from "@destack/scenario";
import { viewInteraction } from "@destack/view/scenario";
import { Loader } from "./loader.tsx";

/** A pane still loading, its indicator waiting the kit's loading delay before it shows. */
export const loaderDelay = defineScenario({
    of: Loader,
    interaction: viewInteraction,
    name: "delay",
    render: (properties) => <Loader {...properties} />,
    // wait the kit's loading delay before showing
    then: [{ style: "animation-delay", of: { css: "[data-slot=loader]" }, is: "0.3s" }],
    when: [],
});
