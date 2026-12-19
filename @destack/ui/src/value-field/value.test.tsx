import { ActionInput, field, Glyph, Icon, type ValueType } from "@destack/object";
import { JsonValue, schema, toJsonSchema } from "@destack/schema";
import { expect, test } from "@destack/test";
import { render } from "@destack/view/test";
import { Value } from "./value.tsx";

/** A point of two numbers. */
const POINT = field.struct({ x: field.number(), y: field.number() });

/** A shape's form: a box of a geometry and a size, or a group. */
const FORM = field.variant({
    box: {
        title: "Box",
        members: { geo: field.enum(["rectangle", "ellipse"]), size: POINT },
    },
    group: { title: "Group", members: {} },
});

test("draw each value kind", () => {
    // draw one value of each kind besides references, which draw as chips
    const choices = [{ value: 1, title: "Urgent", color: "red" as const }];
    const machine = { initial: "open", final: ["done"], transitions: {} };
    const texts = ActionInput.ofSchema(
        "tags",
        JsonValue.of(toJsonSchema(schema.array(schema.string()))),
        "optional",
    ).type;
    const values: readonly { type: ValueType; value: JsonValue | undefined }[] = [
        { type: { kind: "text", form: "plain" }, value: undefined },
        { type: { kind: "text", form: "plain" }, value: "Ship it" },
        { type: { kind: "number" }, value: 1200.5 },
        { type: { kind: "boolean" }, value: false },
        { type: { kind: "choice", choices, machine: undefined }, value: 1 },
        {
            type: { kind: "choice", choices: [{ value: "done", title: "Done" }], machine },
            value: "done",
        },
        { type: texts, value: ["SLA", "uptime"] },
        { type: { kind: "json", schema: {} }, value: { count: 1 } },
        { type: POINT.valueType, value: { x: 0, y: 2.5 } },
        { type: FORM.valueType, value: { kind: "box", geo: "ellipse", size: { x: 4, y: 3 } } },
        { type: FORM.valueType, value: { kind: "group" } },
    ];
    const drawn = values.map(
        ({ type, value }) =>
            render(() => <Value type={type} value={value} />).container.textContent,
    );

    expect(drawn).toEqual([
        "–",
        "Ship it",
        "1,200.5",
        "–",
        "Urgent",
        "Done",
        "SLAuptime",
        "count: 1",
        "x: 0, y: 2.5",
        "Box · geo: ellipse, size: (x: 4, y: 3)",
        "Group",
    ]);
});

test("draw an icon as its glyph", () => {
    // draw a glyph and an icon's glyph as an image named by the icon, never as JSON
    const types = [field.json(Glyph).valueType, field.json(Icon).valueType];
    const drawn = types.map((type) => {
        const { container } = render(() => <Value type={type} value={{ icon: "brain-off" }} />);

        return [
            container.textContent,
            container.querySelector('[role="img"]')?.getAttribute("aria-label"),
        ];
    });

    expect(drawn).toEqual([
        ["", "brain-off"],
        ["", "brain-off"],
    ]);
});
