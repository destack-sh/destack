import type { ObjectValue } from "@destack/object";
import { expect, test } from "@destack/test";
import { render } from "@destack/view/test";
import { Value } from "./value.tsx";

test("draw each value kind", () => {
    // draw one value of each kind besides references, which draw as chips
    const values: readonly ObjectValue[] = [
        { kind: "absent" },
        { kind: "text", value: "Ship it" },
        { kind: "number", value: 1200.5, format: undefined },
        { kind: "boolean", value: false },
        { kind: "choice", value: 1, title: "Urgent", color: "red" },
        { kind: "state", value: "done", title: "Done", stage: "final" },
        { kind: "texts", value: ["SLA", "uptime"] },
        { kind: "json", value: { count: 1 } },
    ];
    const drawn = values.map(
        (value) => render(() => <Value value={value} />).container.textContent,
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
