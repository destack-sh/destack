import { fileURLToPath } from "node:url";
import { machineSetup, TestDistribution } from "@destack/machine/computer/test";
import cliSetup from "./scenario.setup.ts";

// prebuild the shared distribution packages, layer and scenario images in one pass
await TestDistribution.prebuild([
    {
        setup: machineSetup,
        root: fileURLToPath(new URL("../../../machine/", import.meta.url)),
    },
    {
        setup: cliSetup,
        root: fileURLToPath(new URL("../../", import.meta.url)),
    },
]);
