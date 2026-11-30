import { setupRun } from "@destack/machine/computer/test/setup";
import { TestComputer } from "@destack/machine/computer/test";
import { TestRun } from "@destack/db/test/run";
import { fileURLToPath } from "node:url";

/** Set the run up with its fixtures, building the home terminals fork. */
export default setupRun(
    {
        notebooks: fileURLToPath(new URL("../../tests/fixture/notebooks/", import.meta.url)),
        starter: fileURLToPath(new URL("../../tests/fixture/starter/", import.meta.url)),
        viewer: fileURLToPath(new URL("../../tests/fixture/viewer/", import.meta.url)),
        greeter: fileURLToPath(new URL("../../tests/fixture/greeter/", import.meta.url)),
    },
    [(run) => TestRun.image(TestComputer.homeTemplate([]), run)],
);
