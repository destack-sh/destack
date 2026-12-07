import { fileURLToPath } from "node:url";
import { expect, test } from "@destack/test";
import acorn from "../phosphor/icon/acorn.ts";
import { ICON_NAMES } from "../phosphor/names.ts";
import { IconDrawing } from "../icon/icon.ts";
import { PackageVersion } from "@destack/package";
import { testHost } from "@destack/test/host";
import { IconName, PhosphorIconName } from "./name.ts";

/** A package declaring its own icons. */
const TASKS = PackageVersion.parse({
    id: "package-01996ab0-0000-7000-8000-00000000000c",
    name: "@destack/tasks",
    version: "2026.9.0",
});

test("validate names and read a drawing file", async () => {
    // validate three names and read the acorn's file
    const { files } = testHost();
    const drawing = await files.readTextFile(
        fileURLToPath(IconDrawing.url(PhosphorIconName.parse("acorn"))),
    );
    const symbols = Object.entries(acorn).map(
        ([weight, body]) => `<symbol id="${weight}" viewBox="0 0 256 256">${body}</symbol>`,
    );

    expect({
        accepted: IconName.safeParse("book-open").success,
        declared: IconName.safeParse({ package: TASKS, name: "priority-high" }).success,
        refused: IconName.safeParse("book-closed-shut").success,
        first: ICON_NAMES[0],
        drawing,
    }).toEqual({
        accepted: true,
        declared: true,
        refused: false,
        first: "acorn",
        drawing: `<svg xmlns="http://www.w3.org/2000/svg">${symbols.join("")}</svg>\n`,
    });
});
