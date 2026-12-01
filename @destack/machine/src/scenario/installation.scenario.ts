import { t } from "@destack/locale";
import { installation } from "@destack/stack/object";
import { defineScenario } from "@destack/package/declare";
import { machineInteraction } from "./interaction.ts";

/** Publish an app's release. */
export const publish = defineScenario({
    of: installation,
    interaction: machineInteraction,
    name: "publish",
    description: t`Publish an app's release.`,
    given: { examples: [] },
    parameters: {},
    when: [
        {
            operation: "release.publish",
            times: 1,
            step: { action: "publish", fixture: "apps" },
        },
    ],
});

/** Install a published app in the owner's home. */
export const create = defineScenario({
    of: installation,
    interaction: machineInteraction,
    name: "create",
    description: t`Install a published app in the owner's home.`,
    given: { examples: [] },
    parameters: {},
    when: [
        { action: "publish", fixture: "apps" },
        {
            operation: "app.install",
            times: 1,
            step: { action: "install", fixture: "apps" },
        },
    ],
    then: [{ observe: { count: "team" }, is: 0 }],
});

/** Launch the start page from the browser. */
export const launch = defineScenario({
    of: installation,
    interaction: machineInteraction,
    name: "launch",
    description: t`Launch the start page from the browser.`,
    given: { examples: [] },
    parameters: { launches: 3 },
    when: [
        {
            operation: "app.launch",
            times: "{launches}",
            step: { action: "launch", installation: "home", view: "start" },
        },
    ],
});

/** Update an installed app to its next release. */
export const update = defineScenario({
    of: installation,
    interaction: machineInteraction,
    name: "update",
    description: t`Update an installed app to its next release.`,
    given: { examples: [] },
    parameters: {},
    when: [
        { action: "publish", fixture: "apps" },
        { action: "install", fixture: "apps" },
        { action: "publish", fixture: "apps-next" },
        {
            operation: "app.update",
            times: 1,
            step: { action: "update", installation: "apps", release: "apps-next" },
        },
    ],
    then: [{ observe: { count: "team" }, is: 0 }],
});
