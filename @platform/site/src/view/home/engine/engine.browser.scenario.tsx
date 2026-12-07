import { t } from "@destack/locale";
import { defineScenario } from "@destack/scenario";
import { TimeZone } from "@destack/schema";
import { useEnvironment } from "@destack/view";
import { viewInteraction } from "@destack/view/scenario";
import * as style from "@destack/style";
import { Story, StoryContext } from "../stack/story";
import { Engine } from "./engine";

/** Draw the engine section in the story of the scenario's week. */
function Section() {
    const { clock, timeZone } = useEnvironment();
    const story = Story.of(TimeZone.date(timeZone, clock.now()), timeZone);

    return (
        <StoryContext value={() => story}>
            <div {...style.attrs(styles.fit)}>
                <Engine />
            </div>
        </StoryContext>
    );
}

/** Open the piano app's code from the dock, its blocks lit beside the parts they make. */
export const code = defineScenario({
    of: Engine,
    interaction: viewInteraction,
    name: "code",
    description: t`Open the piano app's code from the dock, its blocks lit beside the parts they make.`,
    layout: "fullscreen",
    render: () => <Section />,
    parameters: {},
    when: [{ click: { role: "radio", name: "Code" } }, { wait: 1500 }],
});

/** The scenario styles. */
const styles = style.create({
    fit: {
        zoom: 0.75,
    },
});
