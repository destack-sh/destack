import { defineScenario } from "@destack/scenario";
import * as style from "@destack/style";
import { untrack, useLocale } from "@destack/view";
import { viewInteraction } from "@destack/view/scenario";
import { SpaceWindow } from "./browser";
import { contentsOf } from "./content";
import { Demo, DemoContext } from "./demo";
import { FIRST_SCENE } from "./scene";
import { Space } from "./space";
import { Story, StoryContext } from "./story";

/** Draw your space at a figure's size, an app shown, its story told from the scenario's today. */
export function Figure(properties: { readonly app: string; readonly view?: string }) {
    // tell the story
    const story = new Story();

    // show the app in a space of its own
    const locale = useLocale();
    const demo = untrack(() => {
        const contents = contentsOf(story, (message) => locale().render(message));

        return new Demo(new Space(contents, story.now), story, FIRST_SCENE.shot, []);
    });
    untrack(() => demo.show(properties.app, properties.view));

    return (
        <StoryContext value={() => story}>
            <DemoContext value={() => demo}>
                <div {...style.attrs(styles.figure)}>
                    <SpaceWindow />
                </div>
            </DemoContext>
        </StoryContext>
    );
}

/** Show Home in your space. */
export const home = defineScenario({
    of: SpaceWindow,
    interaction: viewInteraction,
    name: "home",
    layout: "padded",
    render: () => <Figure app="Home" />,
    parameters: {},
    when: [{ wait: 300 }],
});

/** Show Pages in your space. */
export const pages = defineScenario({
    of: SpaceWindow,
    interaction: viewInteraction,
    name: "pages",
    layout: "padded",
    render: () => <Figure app="Pages" />,
    parameters: {},
    when: [{ wait: 300 }],
});

/** Show Tasks in your space. */
export const tasks = defineScenario({
    of: SpaceWindow,
    interaction: viewInteraction,
    name: "tasks",
    layout: "padded",
    render: () => <Figure app="Tasks" />,
    parameters: {},
    when: [{ wait: 300 }],
});

/** Show Mail in your space. */
export const mail = defineScenario({
    of: SpaceWindow,
    interaction: viewInteraction,
    name: "mail",
    layout: "padded",
    render: () => <Figure app="Mail" />,
    parameters: {},
    when: [{ wait: 300 }],
});

/** Show Canvas in your space. */
export const canvas = defineScenario({
    of: SpaceWindow,
    interaction: viewInteraction,
    name: "canvas",
    layout: "padded",
    render: () => <Figure app="Canvas" />,
    parameters: {},
    when: [{ wait: 300 }],
});

/** Show Contacts in your space. */
export const contacts = defineScenario({
    of: SpaceWindow,
    interaction: viewInteraction,
    name: "contacts",
    layout: "padded",
    render: () => <Figure app="Contacts" />,
    parameters: {},
    when: [{ wait: 300 }],
});

/** Show Calendar in your space. */
export const calendar = defineScenario({
    of: SpaceWindow,
    interaction: viewInteraction,
    name: "calendar",
    layout: "padded",
    render: () => <Figure app="Calendar" />,
    parameters: {},
    when: [{ wait: 300 }],
});

/** Show Finance in your space. */
export const finance = defineScenario({
    of: SpaceWindow,
    interaction: viewInteraction,
    name: "finance",
    layout: "padded",
    render: () => <Figure app="Finance" />,
    parameters: {},
    when: [{ wait: 300 }],
});

/** Show Cookbook in your space. */
export const cookbook = defineScenario({
    of: SpaceWindow,
    interaction: viewInteraction,
    name: "cookbook",
    layout: "padded",
    render: () => <Figure app="Cookbook" />,
    parameters: {},
    when: [{ wait: 300 }],
});

/** Put the shopping of a recipe into Tasks. */
export const addShopping = defineScenario({
    of: SpaceWindow,
    interaction: viewInteraction,
    name: "addShopping",
    layout: "padded",
    render: () => <Figure app="Cookbook" />,
    parameters: {},
    when: [{ click: { role: "button", name: "Add shopping to Tasks" } }],
});

/** Mark tonight's recipe as cooked. */
export const cookRecipe = defineScenario({
    of: SpaceWindow,
    interaction: viewInteraction,
    name: "cookRecipe",
    layout: "padded",
    render: () => <Figure app="Cookbook" />,
    parameters: {},
    when: [{ click: { role: "button", name: "Cooked" } }],
});

/** Open a payment beside the others. */
export const openPayment = defineScenario({
    of: SpaceWindow,
    interaction: viewInteraction,
    name: "openPayment",
    layout: "padded",
    render: () => <Figure app="Finance" />,
    parameters: {},
    when: [{ click: { text: "A new book" } }],
});

/** Show the connections of your space. */
export const connections = defineScenario({
    of: SpaceWindow,
    interaction: viewInteraction,
    name: "connections",
    layout: "padded",
    render: () => <Figure app="Settings" view="connections" />,
    parameters: {},
    when: [{ wait: 300 }],
});

/** Connect Outlook. */
export const connectOutlook = defineScenario({
    of: SpaceWindow,
    interaction: viewInteraction,
    name: "connectOutlook",
    layout: "padded",
    render: () => <Figure app="Settings" view="connections" />,
    parameters: {},
    when: [{ click: { role: "button", name: "Connect Outlook" } }, { wait: 300 }],
});

/** The scenario styles. */
const styles = style.create({
    figure: {
        height: "640px",
        maxWidth: "100%",
        width: "720px",
    },
});
