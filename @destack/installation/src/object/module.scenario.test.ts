import { join } from "node:path";
import { expect, test } from "@destack/test";
import { testHost } from "@destack/test/host";

test("load each object module on its own", async () => {
    // list the object modules beside this test
    const { files, process } = testHost();
    const modules = (await files.readDirectory(import.meta.dirname))
        .map((entry) => entry.name)
        .filter((name) => name.endsWith(".ts") && !name.includes(".test."))
        .toSorted();

    // import each in a fresh process from the package, as an entry another package reaches first
    const root = join(import.meta.dirname, "..", "..");
    const loads = await Promise.all(
        modules.map(async (name) => {
            const script = `await import("./src/object/${name}")`;
            const loading = process.spawn(["bun", "-e", script], {
                workingDirectory: root,
                stderr: "pipe",
            });
            const { code, stderr } = await loading.output();

            return [name, code === 0 ? "loaded" : new TextDecoder().decode(stderr).trim()];
        }),
    );

    // load every module without reading an object before its module defines it
    expect(loads).toEqual(modules.map((name) => [name, "loaded"]));
});
