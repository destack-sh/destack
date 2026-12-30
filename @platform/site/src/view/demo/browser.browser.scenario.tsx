import { defineScenario } from "@destack/scenario";
import { present, TimeZone } from "@destack/schema";
import * as style from "@destack/style";
import { untrack, useEnvironment, useLocale } from "@destack/view";
import { viewInteraction } from "@destack/view/scenario";
import { SpaceBrowser } from "./browser";
import { contentsOf } from "./content";
import { Demo, DemoContext } from "./demo";
import { SCENES } from "./scene";
import { Space } from "./space";
import { Story, StoryContext } from "./story";

/** Draw your space at a figure's size, an app shown, its story told from the scenario's today. */
export function Figure(properties: { readonly app: string }) {
    // tell the story from the scenario's clock
    const { clock, timeZone } = useEnvironment();
    const story = Story.of(TimeZone.date(timeZone, clock.now()), timeZone);

    // show the app in a space of its own
    const locale = useLocale();
    const demo = untrack(() => {
        const contents = contentsOf(story, (message) => locale().render(message));

        return new Demo(new Space(contents), story, present(SCENES[0], "the first scene"), []);
    });
    untrack(() => demo.show(properties.app));

    return (
        <StoryContext value={() => story}>
            <DemoContext value={() => demo}>
                <div {...style.attrs(styles.figure)}>
                    <SpaceBrowser />
                </div>
            </DemoContext>
        </StoryContext>
    );
}

/** Show Pages in your space. */
export const pages = defineScenario({
    of: SpaceBrowser,
    interaction: viewInteraction,
    name: "pages",
    layout: "padded",
    render: () => <Figure app="Pages" />,
    parameters: {},
    when: [{ wait: 300 }],
});

/** Show Tasks in your space. */
export const tasks = defineScenario({
    of: SpaceBrowser,
    interaction: viewInteraction,
    name: "tasks",
    layout: "padded",
    render: () => <Figure app="Tasks" />,
    parameters: {},
    when: [{ wait: 300 }],
});

/** Show Mail in your space. */
export const mail = defineScenario({
    of: SpaceBrowser,
    interaction: viewInteraction,
    name: "mail",
    layout: "padded",
    render: () => <Figure app="Mail" />,
    parameters: {},
    when: [{ wait: 300 }],
});

/** Show Canvas in your space. */
export const canvas = defineScenario({
    of: SpaceBrowser,
    interaction: viewInteraction,
    name: "canvas",
    layout: "padded",
    render: () => <Figure app="Canvas" />,
    parameters: {},
    when: [{ wait: 300 }],
});

/** Show Contacts in your space. */
export const contacts = defineScenario({
    of: SpaceBrowser,
    interaction: viewInteraction,
    name: "contacts",
    layout: "padded",
    render: () => <Figure app="Contacts" />,
    parameters: {},
    when: [{ wait: 300 }],
});

/** Show Calendar in your space. */
export const calendar = defineScenario({
    of: SpaceBrowser,
    interaction: viewInteraction,
    name: "calendar",
    layout: "padded",
    render: () => <Figure app="Calendar" />,
    parameters: {},
    when: [{ wait: 300 }],
});

/** The scenario styles. */
const styles = style.create({
    figure: {
        height: "640px",
        width: "720px",
    },
});
