import { none } from "@destack/access";
import { t } from "@destack/locale";
import { defineObject, field } from "@destack/object";
import { Scope } from "@destack/sync";
import { expect, test } from "@destack/test";
import { render } from "@destack/view/test";
import { ObjectProblemContext, ObjectRowIcon } from "./row.tsx";

/** A calendar, whose icon is a calendar. */
const calendar = defineObject(
    {
        name: "calendar",
        plural: "calendars",
        title: t`Calendar`,
        icon: "calendar",
        scope: Scope.universe.id,
        fields: { name: field.string().labeled(t.context("label")`name`) },
        access: { permissions: { read: none() } },
    },
    () => ({}),
);

test("mark an object with a problem in place of its icon", () => {
    const row = { id: "holidays", scope: Scope.universe.id, name: "Holidays" };
    const { container } = render(() => (
        <ObjectProblemContext value={(_object, { id }) => `The address of ${id} is gone`}>
            <ObjectRowIcon object={calendar} row={row} />
        </ObjectProblemContext>
    ));

    // name the problem for people who do not see the icon
    const mark = container.querySelector("[role=img]");
    expect([mark?.getAttribute("aria-label"), container.querySelectorAll("svg").length]).toEqual([
        "The address of holidays is gone",
        1,
    ]);
});
