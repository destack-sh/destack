import { t } from "@destack/locale";
import { defineScenario } from "@destack/scenario";
import { TimeZone } from "@destack/schema";
import * as style from "@destack/style";
import { useEnvironment } from "@destack/view";
import { viewInteraction } from "@destack/view/scenario";
import { type App, appOf, SpaceBrowser } from "./space";
import { Story, StoryContext } from "./story";

/** How far the scrolled welcome page turns, in CSS pixels: past its first two sections. */
const SCROLLED = 720;

/** Draw your space at a figure's size, an app shown, its story told from the scenario's today. */
function Figure(properties: { app: App }) {
    // tell the story from the scenario's clock
    const { clock, timeZone } = useEnvironment();
    const story = Story.of(TimeZone.date(timeZone, clock.now()), timeZone);

    return (
        <StoryContext value={() => story}>
            <div {...style.attrs(styles.figure)}>
                <SpaceBrowser shown={properties.app} isChanged onShow={() => undefined} />
            </div>
        </StoryContext>
    );
}

/** Show Pages in your space. */
export const pages = defineScenario({
    of: SpaceBrowser,
    interaction: viewInteraction,
    name: "pages",
    description: t`Show Pages in your space.`,
    layout: "padded",
    render: () => <Figure app={appOf("Pages")} />,
    parameters: {},
    when: [{ wait: 300 }],
});

/** Scroll the welcome page in Pages down to its kinds of software and moving in. */
export const pagesScrolled = defineScenario({
    of: SpaceBrowser,
    interaction: viewInteraction,
    name: "pagesScrolled",
    description: t`Scroll the welcome page in Pages down to its kinds of software and moving in.`,
    layout: "padded",
    render: () => <Figure app={appOf("Pages")} />,
    parameters: {},
    when: [
        { pointerMove: { role: "heading", name: "Welcome to your Destack" } },
        {
            wheel: { deltaY: SCROLLED },
            then: [{ count: { role: "heading", name: "Move in" }, is: 1 }],
        },
        { wait: 300 },
    ],
});

/** Show Tasks in your space. */
export const tasks = defineScenario({
    of: SpaceBrowser,
    interaction: viewInteraction,
    name: "tasks",
    description: t`Show Tasks in your space.`,
    layout: "padded",
    render: () => <Figure app={appOf("Tasks")} />,
    parameters: {},
    when: [{ wait: 300 }],
});

/** Show Mail in your space. */
export const mail = defineScenario({
    of: SpaceBrowser,
    interaction: viewInteraction,
    name: "mail",
    description: t`Show Mail in your space.`,
    layout: "padded",
    render: () => <Figure app={appOf("Mail")} />,
    parameters: {},
    when: [{ wait: 300 }],
});

/** Show Chat in your space. */
export const chat = defineScenario({
    of: SpaceBrowser,
    interaction: viewInteraction,
    name: "chat",
    description: t`Show Chat in your space.`,
    layout: "padded",
    render: () => <Figure app={appOf("Chat")} />,
    parameters: {},
    when: [{ wait: 300 }],
});

/** Show Calendar in your space. */
export const calendar = defineScenario({
    of: SpaceBrowser,
    interaction: viewInteraction,
    name: "calendar",
    description: t`Show Calendar in your space.`,
    layout: "padded",
    render: () => <Figure app={appOf("Calendar")} />,
    parameters: {},
    when: [{ wait: 300 }],
});

/** Show Piano in your space. */
export const piano = defineScenario({
    of: SpaceBrowser,
    interaction: viewInteraction,
    name: "piano",
    description: t`Show Piano in your space.`,
    layout: "padded",
    render: () => <Figure app={appOf("Piano")} />,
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
