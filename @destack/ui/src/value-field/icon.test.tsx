import rulerIcon from "@destack/icon/core/ruler";
import { JsonValue, toJsonSchema } from "@destack/schema";
import { Dimension, Paint } from "@destack/style";
import { expect, test } from "@destack/test";
import { createSignal, flush, type JSX } from "@destack/view";
import { render } from "@destack/view/test";
import { Icon } from "../icon/index.ts";
import { ValueIcon, type ValueIconProperties } from "./icon.tsx";

/** Draw an icon alone, as its markup. */
function drawn(icon: () => JSX.Element): string {
    return render(icon).container.innerHTML;
}

test("follow the value's type", () => {
    // draw a number's icon, then change the type to text
    const [type, setType] = createSignal<ValueIconProperties["type"]>({ kind: "number" });
    const { container } = render(() => <ValueIcon type={type()} />);
    const number = container.innerHTML;
    setType({ kind: "text" });
    flush();

    expect([number, container.innerHTML]).toEqual([
        drawn(() => <Icon icon="hash" />),
        drawn(() => <Icon icon="case-sensitive" />),
    ]);
});

test("show a schema's icon", () => {
    // draw the icons of a paint and of a length
    const named = [Paint, Dimension].map(
        (definition) =>
            render(() => (
                <ValueIcon
                    type={{ kind: "json", schema: JsonValue.object(toJsonSchema(definition)) }}
                />
            )).container,
    );
    const expected = (["paint-bucket", "ruler"] as const).map((icon) =>
        drawn(() => <Icon icon={icon} />),
    );

    expect(named.map((container) => container.innerHTML)).toEqual(expected);
});

test("draw a given icon", () => {
    expect(drawn(() => <ValueIcon type={{ kind: "number" }} icon={rulerIcon} />)).toBe(
        drawn(() => <Icon icon={rulerIcon} />),
    );
});
