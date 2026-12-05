import type { ObjectValue } from "@destack/object";
import { ObjectReference } from "@destack/sync";
import { expect, test } from "@destack/test";
import { render } from "@destack/view/test";
import { Value } from "./value.tsx";

test("draw each value kind", () => {
    // draw one value of each kind, and a reference with and without what it points to
    const values: readonly ObjectValue[] = [
        { kind: "absent" },
        { kind: "text", value: "Ship it" },
        { kind: "number", value: 1200.5, format: undefined },
        { kind: "boolean", value: false },
        { kind: "choice", value: 1, title: "Urgent", color: "red" },
        { kind: "state", value: "done", title: "Done", stage: "final" },
        { kind: "reference", value: reference("list-1") },
        { kind: "json", value: { count: 1 } },
    ];
    const drawn = values.map(
        (value) => render(() => <Value value={value} />).container.textContent,
    );
    const related = render(() => (
        <Value
            value={{ kind: "subject", value: reference("user-1") }}
            related={{ value: reference("user-1"), title: "Ada", icon: { emoji: "🦊" } }}
        />
    )).container.textContent;

    expect({ drawn, related }).toEqual({
        drawn: ["–", "Ship it", "1,200.5", "–", "Urgent", "Done", "list-1", '{"count":1}'],
        related: "🦊Ada",
    });
});

/** Refer to an object in a space by its identifier. */
function reference(id: string): ObjectReference {
    return ObjectReference.parse({
        packageId: "package-01996ab0-0000-7000-8000-000000000009",
        type: "object",
        scope: "space",
        id,
    });
}
