import { defineScenario } from "@destack/scenario";
import { Loader } from "./loader.tsx";

/** A pane still loading its content, with the indicator fading in after a moment. */
export const loaderPane = defineScenario({
    of: Loader,
    name: "pane",
    render: (properties) => <Loader {...properties} />,
    when: [],
});
