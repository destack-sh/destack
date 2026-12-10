import { expect, test } from "@destack/test";
import { ICON_NAMES } from "../core/catalog/name.ts";
import { IconDrawing } from "../icon/icon.ts";
import { PackageVersion } from "@destack/package";
import { CoreIconName, IconName } from "./name.ts";

/** A package declaring its own icons. */
const TASKS = PackageVersion.parse({
    id: "package-01996ab0-0000-7000-8000-00000000000c",
    name: "@destack/tasks",
    version: "2026.9.0",
});

test("validate names and locate their symbols", () => {
    // validate names of each kind, and locate the bell and its filled version
    const url = IconDrawing.url(CoreIconName.parse("bell"));
    const filled = IconDrawing.url("fill/bell");

    expect({
        accepted: ["book-open", "fill/bell", "app/tasks"].map(
            (name) => IconName.safeParse(name).success,
        ),
        declared: IconName.safeParse({ package: TASKS, name: "priority-high" }).success,
        refused: ["book-closed-shut", "fill/book-closed-shut", "tasks"].map(
            (name) => IconName.safeParse(name).success,
        ),
        first: ICON_NAMES[0],
        located: [url, filled].map(
            (each) => each.pathname.split("/").slice(-2).join("/") + each.hash,
        ),
    }).toEqual({
        accepted: [true, true, true],
        declared: true,
        refused: [false, false, false],
        first: "a-arrow-down",
        located: ["sheet/core.svg#bell", "sheet/fill.svg#bell"],
    });
});
