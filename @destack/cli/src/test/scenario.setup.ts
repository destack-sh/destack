import { TestDistribution } from "@destack/machine/computer/test";
import { fileURLToPath } from "node:url";
import { home } from "@destack/machine/scenario";
import {
    boardHome,
    mentionHome,
    notebooksHome,
    notesHome,
    starterHome,
    templatesHome,
} from "./home.ts";

/** The fixture packages terminal tests install, by name and directory. */
const FIXTURES = {
    ...Object.fromEntries(
        ["notebooks", "starter", "viewer", "greeter"].map((name) => [
            name,
            fileURLToPath(new URL(`../../tests/fixture/${name}/`, import.meta.url)),
        ]),
    ),
    notes: fileURLToPath(new URL("../../../view/tests/fixture/notes/", import.meta.url)),
};

/** Set up the CLI's test run with its fixtures and the home worlds its terminals start in. */
export default TestDistribution.setup(new URL(import.meta.url), {
    fixtures: FIXTURES,
    scenarios: [home, notebooksHome, starterHome, templatesHome, notesHome, boardHome, mentionHome],
});
