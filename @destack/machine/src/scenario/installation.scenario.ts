import { t } from "@destack/locale";
import { installation } from "@destack/installation/object";
import { defineScenario } from "@destack/scenario";
import { machineInteraction } from "./interaction.ts";
import { home } from "./home.ts";

/** Publish an app's release. */
export const publish = defineScenario({
    of: installation,
    interaction: machineInteraction,
    name: "publish",
    description: t`Publish an app's release.`,

    from: home,
    parameters: {},
    when: [{ publish: "apps", operation: "release.publish", times: 1 }],
});

/** Install a published app in the owner's home. */
export const create = defineScenario({
    of: installation,
    interaction: machineInteraction,
    name: "create",
    description: t`Install a published app in the owner's home.`,

    from: home,
    parameters: {},
    when: [
        { publish: "apps" },
        { install: "apps", release: "apps", operation: "app.install", times: 1 },
    ],
    then: [{ count: "team", is: 0 }],
});

/** Launch the start page from the browser. */
export const launch = defineScenario({
    of: installation,
    interaction: machineInteraction,
    name: "launch",
    description: t`Launch the start page from the browser.`,

    from: home,
    parameters: { launches: 3 },
    when: [{ launch: "home", view: "start", operation: "app.launch", times: "{launches}" }],
});

/** Update an installed app to its next release. */
export const update = defineScenario({
    of: installation,
    interaction: machineInteraction,
    name: "update",
    description: t`Update an installed app to its next release.`,

    from: home,
    parameters: {},
    when: [
        { publish: "apps" },
        { install: "apps", release: "apps" },
        { publish: "apps-next" },
        { update: "apps", release: "apps-next", operation: "app.update", times: 1 },
    ],
    then: [{ count: "team", is: 0 }],
});
