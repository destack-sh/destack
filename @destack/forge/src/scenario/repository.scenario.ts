import { t } from "@destack/locale";
import { defineScenario } from "@destack/package/declare";
import { repository } from "@destack/registry/object";
import { forgeInteraction } from "./interaction.ts";

/** The runs and warm-up runs of each operation. */
const PARAMETERS = { runs: 3, warmup: 1 };

/** Work on a platform repository with git. */
export const workOnRepository = defineScenario({
    of: repository,
    interaction: forgeInteraction,
    name: "workOn",
    description: t`Create a platform repository, push to it, clone it and pull it.`,

    parameters: PARAMETERS,
    when: [
        { create: {}, operation: "repository.create", times: "{runs}", warmup: "{warmup}" },
        // commit once per push, and once more for the clones to pull
        { commit: "{runs + warmup + 1}" },
        { push: {}, operation: "repository.push", times: "{runs}", warmup: "{warmup}" },
        {
            clone: {},
            operation: "repository.clone",
            times: "{runs}",
            warmup: "{warmup}",
            then: [{ read: "synced", is: true }],
        },
        { push: {} },
        {
            pull: {},
            operation: "repository.pull",
            times: "{runs}",
            warmup: "{warmup}",
            then: [{ read: "synced", is: true }],
        },
    ],
});
