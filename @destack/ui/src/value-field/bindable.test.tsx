import { type Duration, type JsonValue, present } from "@destack/schema";
import type { Bindable } from "@destack/style";
import { expect, test } from "@destack/test";
import { createSignal, flush, type JSX } from "@destack/view";
import { render, stubPopovers, wait } from "@destack/view/test";
import {
    ColorInput,
    DimensionInput,
    FontFamilyInput,
    type InputProperties,
    TimeInput,
} from "./index.ts";

/** Draw a value that binds to a token where some tokens are set, recording what it gives. */
function draw<Value extends JsonValue | undefined>(
    start: NoInfer<Value>,
    Input: (properties: InputProperties<Value>) => JSX.Element,
) {
    const given: Value[] = [];
    const [shown, show] = createSignal<{ readonly value: Value | undefined }>({ value: start });
    const { container } = render(() => (
        <div
            style={{
                "--destack-radius-2": "6px",
                "--destack-color-border": "#e6e6e6",
                "--destack-font-text": "Inter, sans-serif",
                "--destack-motion-duration-short": "150ms",
            }}
        >
            <Input
                mixed={false}
                aria-label="Radius"
                disabled={false}
                value={shown().value}
                onValueChange={(next) => {
                    given.push(next);
                    show({ value: next });
                }}
            />
        </div>
    ));
    const click = (label: string): void => {
        present(container.querySelector<HTMLElement>(`[aria-label="${label}"]`), label).click();
        flush();
    };

    return { container, given, click };
}

test("bind a length to a token", () => {
    stubPopovers();
    const { container, given, click } = draw({ value: 16, unit: "px" }, DimensionInput);

    // open the menu of dimension tokens, and pick one
    click("Bind to token");
    present(document.querySelector<HTMLElement>('[data-value="{space.4}"]'), "space.4").click();
    flush();

    expect([given, container.querySelector("[data-slot=token]")?.textContent]).toEqual([
        ["{space.4}"],
        "space.4",
    ]);
});

test("list matching tokens first", async () => {
    stubPopovers();
    const { click } = draw({ value: 6, unit: "px" }, DimensionInput);
    await wait(0);
    click("Bind to token");
    const matching = [...document.querySelectorAll("[data-value^=Matching]")].map((item) =>
        item.getAttribute("data-value"),
    );

    expect(matching).toEqual(["Matching {radius.2}"]);
});

test("detach a token", async () => {
    const { given, click } = draw("{radius.2}", DimensionInput);
    await wait(0);
    click("Detach from token");

    expect(given).toEqual([{ value: 6, unit: "px" }]);
});

test("offer binding again", async () => {
    // detach a length, a color, fonts and a duration, then look for each field's bind button
    stubPopovers();
    const cases = [
        draw("{radius.2}", DimensionInput),
        draw("{color.border}", ColorInput),
        draw("{font.text}", FontFamilyInput),
        draw<Bindable<Duration>>("{motion.duration.short}", (properties) => (
            <TimeInput {...properties} icon="timer" />
        )),
    ];
    await wait(0);
    const after = cases.map(({ container, click }) => {
        click("Detach from token");

        return container.querySelector('[aria-label="Bind to token"]') !== null;
    });

    expect(after).toEqual([true, true, true, true]);
});
