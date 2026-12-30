import { defineScenario } from "@destack/scenario";
import { viewInteraction } from "@destack/view/scenario";
import { Home } from "./home";

/** Scroll through the home page: your apps in one space, then the engine under them. */
export const homeSections = defineScenario({
    of: Home,
    interaction: viewInteraction,
    name: "sections",
    layout: "fullscreen",
    render: () => <Home />,
    parameters: {},
    when: [
        { wait: 2000 },
        { press: "PageDown" },
        { wait: 2000 },
        { press: "PageDown" },
        { wait: 2000 },
    ],
});
