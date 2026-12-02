import { t } from "@destack/locale";
import { defineScenario } from "@destack/package/declare";
import { terminalInteraction } from "../scenario/interaction.ts";
import { CommandLine } from "./line.ts";

/** The runs and warm-up runs. */
const PARAMETERS = { runs: 3, warmup: 1 };

/** Ask who is signed in. */
export const showWhoami = defineScenario({
    of: CommandLine,
    interaction: terminalInteraction,
    name: "showWhoami",
    description: t`Ask who is signed in.`,

    parameters: PARAMETERS,
    when: [
        {
            execute: ["whoami", "--json"],
            operation: "cli.whoami",
            times: "{runs}",
            warmup: "{warmup}",
            then: [{ read: "output", field: "status", is: "authenticated" }],
        },
    ],
});

/** List the owner's spaces. */
export const listSpaces = defineScenario({
    of: CommandLine,
    interaction: terminalInteraction,
    name: "listSpaces",
    description: t`List the owner's spaces.`,

    parameters: PARAMETERS,
    when: [
        {
            execute: ["spaces", "--json"],
            operation: "space.list",
            times: "{runs}",
            warmup: "{warmup}",
            then: [{ read: "output", field: "name", is: ["home"] }],
        },
    ],
});

/** List the home's installations. */
export const listInstallations = defineScenario({
    of: CommandLine,
    interaction: terminalInteraction,
    name: "listInstallations",
    description: t`List the home's installations.`,

    parameters: PARAMETERS,
    when: [
        {
            execute: ["--space", "home", "installations", "--json"],
            operation: "installation.list",
            times: "{runs}",
            warmup: "{warmup}",
            then: [
                {
                    read: "output",
                    field: "name",
                    is: [
                        "connection",
                        "forge",
                        "home",
                        "inbox",
                        "message",
                        "observability",
                        "social",
                        "stack",
                        "vault",
                    ],
                },
            ],
        },
    ],
});

/** The credential request git sends its helper for a repository at the universe's origin. */
const CREDENTIAL_REQUEST = "capability[]=authtype\nprotocol=https\nhost=universe.test\n\n";

/** Answer git's credential request. */
export const answerGitCredential = defineScenario({
    of: CommandLine,
    interaction: terminalInteraction,
    name: "answerGitCredential",
    description: t`Answer git's credential request with the owner's token.`,

    parameters: PARAMETERS,
    when: [
        {
            execute: ["git", "credential", "get"],
            input: CREDENTIAL_REQUEST,
            operation: "git.credential",
            times: "{runs}",
            warmup: "{warmup}",
        },
    ],
});
