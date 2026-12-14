import { Localization, SOURCE_LOCALE } from "@destack/locale";
import { expect, test } from "@destack/test";
import { ObjectReference } from "@destack/sync";
import { Cell } from "./cell.ts";

/** A referenced task. */
const TASK = ObjectReference.parse({
    packageId: "package-01996ab0-0000-7000-8000-00000000000c",
    type: "task",
    scope: "space-home",
    id: "task-01996ab0-0000-7000-8000-000000000001",
});

/** Write a value on an unpainted surface, a terminal's or a program's. */
function written(isTerminal: boolean): string {
    const surface = {
        isTerminal,
        style: (_format: unknown, text: string) => text,
        tone: (_tone: unknown, text: string) => text,
        swatch: (_hue: unknown, text: string) => text,
        timeZone: "UTC",
        locale: "en",
        localization: Localization.of(SOURCE_LOCALE, [], { timeZone: "UTC" }),
    };

    return Cell.of({ kind: "object", types: "any" }, TASK, surface, 0).text;
}

test("write a reference by its object's id", () => {
    // write the id for a person and for a program alike
    expect([written(true), written(false)]).toEqual([TASK.id, TASK.id]);
});
