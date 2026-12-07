import { t } from "@destack/locale";
import { defineScenario } from "@destack/scenario";
import { TimeZone } from "@destack/schema";
import { useEnvironment } from "@destack/view";
import { viewInteraction } from "@destack/view/scenario";
import { Home } from "./home";

/** Render the home page, its story told from the scenario's today. */
function Page() {
    const { clock, timeZone } = useEnvironment();

    return <Home today={TimeZone.date(timeZone, clock.now())} zone={timeZone} />;
}

/** Scroll through the home page: your apps in one space, then the engine under them. */
export const homeSections = defineScenario({
    of: Home,
    interaction: viewInteraction,
    name: "sections",
    description: t`Scroll through the home page: your apps in one space, then the engine under them.`,
    layout: "fullscreen",
    render: () => <Page />,
    parameters: {},
    when: [
        { wait: 2000 },
        { press: "PageDown" },
        { wait: 2000 },
        { press: "PageDown" },
        { wait: 2000 },
    ],
});
