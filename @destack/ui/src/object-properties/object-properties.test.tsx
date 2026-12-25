import { none, principal } from "@destack/access";
import { argument, plural, t } from "@destack/locale";
import { defineObject, field } from "@destack/object";
import type { JsonObject } from "@destack/schema";
import { Scope } from "@destack/sync";
import { expect, onTestFinished, test } from "@destack/test";
import { ActionHost, ActionRegistry } from "@destack/view";
import { render, wait } from "@destack/view/test";
import { ObjectProperty, ObjectPropertyLines } from "./index.ts";

/** A shape set by its position, size, turn, lock and name. */
const shape = defineObject(
    {
        name: "shape",
        plural: "shapes",
        title: t`${plural(argument("count"), { one: "shape", other: "shapes" })}`,
        scope: Scope.universe.id,
        fields: {
            name: field.string().labeled(t`name`),
            x: field.number().labeled(t`x`),
            y: field.number().labeled(t`y`),
            width: field.number().labeled(t`width`),
            height: field.number().labeled(t`height`),
            rotation: field.number().labeled(t`rotation`),
            isLocked: field
                .boolean({
                    false: { title: t`Unlocked`, icon: "lock-open" },
                    true: { title: t`Locked`, icon: "lock" },
                })
                .labeled(t`locked`),
            isClosed: field.boolean().labeled(t`closed`),
            depth: field.number().labeled(t`depth`),
            fill: field.string().labeled(t`fill`),
            source: field
                .string()
                .optional()
                .immutable()
                .labeled(t`source`),
        },
        access: { permissions: { read: none(), write: none() } },
    },
    (method) => ({ update: method.update({ permission: "write" }) }),
);

/** Attach a person to the actions, as every page does before it renders. */
function attach(): ActionRegistry {
    // let go of them with the test
    const actions = new ActionRegistry();
    const attaching = new AbortController();
    onTestFinished(() => attaching.abort());
    const person = principal.user.reference(
        Scope.universe.id,
        "user-01996ab0-0000-7000-8000-000000000001",
    );
    actions.attach(
        {
            open: ActionHost.closed,
            clients: new Map(),
            scope: Scope.universe.id,
            person,
            installation: "installation-1",
        },
        attaching.signal,
    );

    return actions;
}

test("pair neighbouring small values into lines", () => {
    const lines = ObjectProperty.lines(shape, [
        "name",
        "x",
        "y",
        "width",
        "height",
        "rotation",
        "isLocked",
        "isClosed",
        "depth",
    ]);

    // pair numbers and booleans with their own titles, and set every other field alone
    expect(lines).toEqual([
        ["name"],
        ["x", "y"],
        ["width", "height"],
        ["rotation", "isLocked"],
        ["isClosed"],
        ["depth"],
    ]);
});

test("set the fields on the rows it shows", async () => {
    const actions = attach();

    // draw a shape's lines with no place around them
    const row = { id: "shape-1", scope: Scope.universe.id, name: "Disc", fill: "red" };
    const { container } = render(() => <ObjectPropertyLines object={shape} rows={[row]} />, {
        actions,
    });
    await wait(0);

    // expect the fill's pill to set the shown shape
    const pill = container.querySelector("[data-slot=action-select]");
    expect(actions.targets(shape.setter("fill"), pill)).toEqual([
        shape.reference(Scope.universe.id, "shape-1"),
    ]);
});

test("leave out a field that nobody sets while no row has a value", () => {
    const labels = [null, "import"].map((source) => {
        const { container } = render(
            () => (
                <ObjectProperty
                    object={shape}
                    rows={[{ id: "shape-1", scope: Scope.universe.id, source }]}
                    name="source"
                />
            ),
            { actions: attach() },
        );

        return container.textContent;
    });

    expect(labels).toEqual(["", "Sourceimport"]);
});

/** Letters, waiting or sent. */
const letter = defineObject(
    {
        name: "letter",
        plural: "letters",
        title: t`${plural(argument("count"), { one: "letter", other: "letters" })}`,
        scope: Scope.universe.id,
        fields: {
            state: field
                .variant({
                    waiting: { title: t`Waiting`, members: { reason: field.string().optional() } },
                    sent: { title: t`Sent`, members: { by: field.string().optional() } },
                })
                .labeled(t`state`),
        },
        access: { permissions: { read: none(), write: none() } },
    },
    (method) => ({ update: method.update({ permission: "write" }) }),
);

test("write a variant's other kind whole", async () => {
    // draw a waiting letter's state, whose setter records what it takes
    const actions = attach();
    const given: unknown[] = [];
    const state = { kind: "waiting", reason: "no stamp" };
    const row = { id: "letter-1", scope: Scope.universe.id, state };
    const setter = letter.setter("state");
    onTestFinished(actions.handle(setter, { run: ({ values }) => void given.push(values) }));
    const { container } = render(() => <ObjectPropertyLines object={letter} rows={[row]} />, {
        actions,
    });
    await wait(0);

    // take the other kind
    [...container.querySelectorAll<HTMLElement>("[role=radio]")]
        .find((each) => each.textContent === "Sent")
        ?.click();
    await wait(0);

    // expect the kind alone, without the other's members cleared
    expect(given).toEqual([
        { id: [letter.reference(Scope.universe.id, "letter-1")], state: { kind: "sent" } },
    ]);
});
