import { ActionInput, type ValueType } from "@destack/object";
import { JsonValue, schema, toJsonSchema } from "@destack/schema";
import { expect, test } from "@destack/test";
import { render } from "@destack/view/test";
import { Value } from "./value.tsx";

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
        '{"count":1}',
    ]);
});
