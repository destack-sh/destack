import { defineScenario } from "@destack/scenario";
import { viewInteraction } from "@destack/view/scenario";
import { Screenshot } from "./screenshot";

/** Draw the screenshot of Home. */
export const home = defineScenario({
    of: Screenshot,
    interaction: viewInteraction,
    name: "home",
    layout: "fullscreen",
    render: () => <Screenshot name="home" />,
    parameters: {},
    when: [{ wait: 1000 }],
});

/** Draw the screenshot of a task. */
export const tasks = defineScenario({
    of: Screenshot,
    interaction: viewInteraction,
    name: "tasks",
    layout: "fullscreen",
    render: () => <Screenshot name="tasks" />,
    parameters: {},
    when: [{ wait: 1000 }],
});

/** Draw the screenshot of Canvas. */
export const canvas = defineScenario({
    of: Screenshot,
    interaction: viewInteraction,
    name: "canvas",
    layout: "fullscreen",
    render: () => <Screenshot name="canvas" />,
    parameters: {},
    when: [{ wait: 1000 }],
});

/** Draw the screenshot of Mail. */
export const mail = defineScenario({
    of: Screenshot,
    interaction: viewInteraction,
    name: "mail",
    layout: "fullscreen",
    render: () => <Screenshot name="mail" />,
    parameters: {},
    when: [{ wait: 1000 }],
});

/** Draw the screenshot of Inbox. */
export const inbox = defineScenario({
    of: Screenshot,
    interaction: viewInteraction,
    name: "inbox",
    layout: "fullscreen",
    render: () => <Screenshot name="inbox" />,
    parameters: {},
    when: [{ wait: 1000 }],
});

/** Draw the screenshot of History. */
export const history = defineScenario({
    of: Screenshot,
    interaction: viewInteraction,
    name: "history",
    layout: "fullscreen",
    render: () => <Screenshot name="history" />,
    parameters: {},
    when: [{ wait: 1000 }],
});

/** Draw the screenshot of Cookbook. */
export const cookbook = defineScenario({
    of: Screenshot,
    interaction: viewInteraction,
    name: "cookbook",
    layout: "fullscreen",
    render: () => <Screenshot name="cookbook" />,
    parameters: {},
    when: [{ wait: 1000 }],
});

/** Draw the screenshot of Calendar. */
export const calendar = defineScenario({
    of: Screenshot,
    interaction: viewInteraction,
    name: "calendar",
    layout: "fullscreen",
    render: () => <Screenshot name="calendar" />,
    parameters: {},
    when: [{ wait: 1000 }],
});

/** Draw the screenshot of two apps alike. */
export const standard = defineScenario({
    of: Screenshot,
    interaction: viewInteraction,
    name: "standard",
    layout: "fullscreen",
    render: () => <Screenshot name="standard" />,
    parameters: {},
    when: [{ wait: 1000 }],
});

/** Draw the screenshot of Connections. */
export const connections = defineScenario({
    of: Screenshot,
    interaction: viewInteraction,
    name: "connections",
    layout: "fullscreen",
    render: () => <Screenshot name="connections" />,
    parameters: {},
    when: [{ wait: 1000 }],
});
