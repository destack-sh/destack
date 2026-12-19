import { fileURLToPath } from "node:url";
import { TestDistribution } from "@destack/machine/computer/test";
import setup from "./scenario.setup.ts";

// warm the CLI's fixture builds, distribution manifest and scenario images
await TestDistribution.warm(setup, fileURLToPath(new URL("../../", import.meta.url)));
