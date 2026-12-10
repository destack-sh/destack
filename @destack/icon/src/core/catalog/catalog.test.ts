import { expect, test } from "@destack/test";
import { testHost } from "@destack/test/host";
import { fileURLToPath } from "node:url";
import { ICONS } from "./icons.ts";

test("list every generated core icon with its categories", async () => {
    // list the generated core modules in name order
    const directory = fileURLToPath(new URL("../icon/", import.meta.url));
    const entries = await testHost().files.readDirectory(directory);
    const generated = entries.map((entry) => entry.name.slice(0, -".ts".length)).toSorted();

    // list exactly those icons, each in at least one category
    expect(ICONS.map((icon) => icon.name)).toEqual(generated);
    expect(ICONS.filter((icon) => icon.categories.length === 0)).toEqual([]);
});
