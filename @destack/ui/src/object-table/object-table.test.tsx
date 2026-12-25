import { none } from "@destack/access";
import { argument, plural, t } from "@destack/locale";
import { defineObject, field } from "@destack/object";
import { Repeat, schema } from "@destack/schema";
import { Scope } from "@destack/sync";
import { expect, test } from "@destack/test";
import { ActionRegistry, flush, For } from "@destack/view";
import { render, stubPopovers, wait } from "@destack/view/test";
import { ObjectTableRow, ObjectTableValue } from "./object-table.tsx";

/** A class of a gym, with fields a menu asks for and structures it does not. */
const lesson = defineObject(
    {
        name: "lesson",
        plural: "lessons",
        title: t`${plural(argument("count"), { one: "lesson", other: "lessons" })}`,
        scope: Scope.universe.id,
        fields: {
            level: field.enum(["easy", "hard"]).labeled(t`level`),
            repeat: field
                .json(Repeat)
                .optional()
                .labeled(t`repeat`),
            rooms: field
                .json(schema.array(schema.string()))
                .default([])
                .labeled(t`rooms`),
        },
        access: { permissions: { read: none(), write: none() } },
    },
    (method) => ({ update: method.update({ permission: "write" }) }),
);

/** A lesson as its table stores it. */
const ROW = {
    id: "lesson-01996ab0-0000-7000-8000-000000000001",
    scope: Scope.universe.id,
    level: "easy",
    repeat: {
        rules: [{ frequency: "weekly", interval: 1, until: "2027-04-28" }],
        firstDay: 1,
        added: [],
        skipped: [],
    },
    rooms: ["Hall", "Yard"],
};

test("show a structure as it is, beside the selects of other fields", async () => {
    stubPopovers();
    const { container } = render(
        () => (
            <table>
                <tbody>
                    <ObjectTableRow object={lesson} row={ROW}>
                        <For each={["level", "repeat", "rooms"]}>
                            {(name) => (
                                <td>
                                    <ObjectTableValue object={lesson} row={ROW} name={name} />
                                </td>
                            )}
                        </For>
                    </ObjectTableRow>
                </tbody>
            </table>
        ),
        { actions: new ActionRegistry() },
    );
    await wait(0);
    flush();

    // expect a select for the level alone, and both structures in words
    const cells = [...container.querySelectorAll("td")];
    const selects = cells.map((cell) => cell.querySelector("[data-slot=action-select]") !== null);
    const [, ...structures] = cells.map((cell) =>
        cell.textContent.replaceAll(/[\u2066-\u2069]/gu, ""),
    );
    expect({ selects, structures }).toEqual({
        selects: [true, false, false],
        structures: ["Every week until Apr 28, 2027", "HallYard"],
    });
});
