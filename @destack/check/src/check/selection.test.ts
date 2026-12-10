import { testSimulation } from "@destack/test/world";
import { expect, test } from "@destack/test";
import { join } from "node:path";
import { selectFiles } from "./selection.ts";

test("select a package's sources around its nested members", async () => {
    // record an app with a fixture member nested in its tests, beside a plain fixture module
    await using simulation = testSimulation();
    const environment = simulation.environment("test");
    const { files } = environment;
    const root = await files.makeTemporaryDirectory("selection-");
    await files.writeTextFile(
        join(root, "bun.lock"),
        `{
  "lockfileVersion": 1,
  "workspaces": {
    "": { "name": "@example/workspace" },
    "packages/app": { "name": "@example/app" },
    "packages/app/tests/fixture/notes": { "name": "@example/notes" },
  },
  "packages": {},
}
`,
    );
    for (const path of [
        "packages/app/package.json",
        "packages/app/src/app.ts",
        "packages/app/tests/app.test.ts",
        "packages/app/tests/fixture/plain.ts",
        "packages/app/tests/fixture/notes/package.json",
        "packages/app/tests/fixture/notes/src/notes.ts",
    ]) {
        await files.mkdir(join(root, path, ".."), { recursive: true });
        await files.writeTextFile(join(root, path), "{}\n");
    }

    // select the app's folders whole, but its tests around the nested notes member
    const selected = await selectFiles({ directory: join(root, "packages/app"), environment });
    expect(selected).toEqual([
        "src",
        "tests/app.test.ts",
        "tests/fixture/plain.ts",
        "package.json",
    ]);
});
