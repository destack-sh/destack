import { expect, test } from "@destack/test";
import acorn from "../phosphor/icon/acorn.ts";
import { ICON_NAMES } from "../phosphor/names.ts";
import { IconDrawing } from "../icon/icon.ts";
import { PackageVersion } from "@destack/package";
import { IconName, PhosphorIconName } from "./name.ts";

/** A package declaring its own icons. */
const TASKS = PackageVersion.parse({
    id: "package-01996ab0-0000-7000-8000-00000000000c",
    name: "@destack/tasks",
    version: "2026.9.0",
});

test("load Phosphor icons by name", async () => {
    // validate names of the set, a package's own icon and a name outside both, and load the acorn's bodies
    const loaded = await IconDrawing.load(PhosphorIconName.parse("acorn"));

    expect({
        accepted: IconName.safeParse("book-open").success,
        declared: IconName.safeParse({ package: TASKS, name: "priority-high" }).success,
        refused: IconName.safeParse("book-closed-shut").success,
        first: ICON_NAMES[0],
        loaded: loaded === acorn,
    }).toEqual({ accepted: true, declared: true, refused: false, first: "acorn", loaded: true });
});
