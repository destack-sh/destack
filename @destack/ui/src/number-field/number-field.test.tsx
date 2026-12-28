import { Locale, Localization } from "@destack/locale";
import { present } from "@destack/schema";
import { expect, test } from "@destack/test";
import { testSimulation } from "@destack/test/world";
import { BrowserSimulation } from "@destack/environment/browser/simulation";
import { flush, LocaleContext } from "@destack/view";
import { render } from "@destack/view/test";
import {
    NumberField,
    NumberFieldInput,
    NumberFieldPrefix,
    type NumberFieldProperties,
} from "./index.ts";

/** Draw a number field, recording what it gives. */
function draw(properties: NumberFieldProperties, tag = "en") {
    const changed: (number | undefined)[] = [];
    const committed: (number | undefined)[] = [];
    const { container } = render(() => (
        <LocaleContext value={() => Localization.of(Locale.parse(tag), [], { timeZone: "UTC" })}>
            <NumberField
                name="count"
                onValueChange={(value) => void changed.push(value)}
                onValueCommitted={(value) => void committed.push(value)}
                {...properties}
            />
        </LocaleContext>
    ));
    const input = present(container.querySelector<HTMLInputElement>("input[type=text]"), "input");
    const type = (text: string) => {
        input.value = text;
        input.dispatchEvent(new InputEvent("input", { bubbles: true }));
        flush();

        return input.value;
    };
    const press = (key: string, modifiers: KeyboardEventInit = {}) => {
        input.dispatchEvent(
            new KeyboardEvent("keydown", { key, bubbles: true, cancelable: true, ...modifiers }),
        );
        flush();

        return input.value;
    };
    const blur = () => {
        input.dispatchEvent(new FocusEvent("blur"));
        flush();

        return input.value;
    };
    const submitted = () => container.querySelector<HTMLInputElement>("input[name=count]")?.value;

    return { container, input, type, press, blur, changed, committed, submitted };
}

/** Settle on a text, and read what the field shows and gives. */
function settle(properties: NumberFieldProperties, text: string) {
    const { type, blur, committed } = draw(properties);
    type(text);

    return [blur(), committed];
}

test("step by keys", () => {
    const { press } = draw({ defaultValue: 1, step: 0.1 });

    expect([
        press("ArrowUp"),
        press("ArrowUp"),
        press("ArrowUp", { shiftKey: true }),
        press("ArrowDown", { altKey: true }),
        press("PageDown"),
    ]).toEqual(["1.1", "1.2", "2.2", "2.19", "1.19"]);
});

test("step a share by one percent", () => {
    const { press, type, blur, committed } = draw({
        defaultValue: 1,
        min: 0,
        max: 1,
        format: { style: "percent" },
    });

    expect([
        press("ArrowDown"),
        press("ArrowDown", { shiftKey: true }),
        press("ArrowUp"),
        type("50"),
        blur(),
        committed.at(-1),
    ]).toEqual(["99%", "89%", "90%", "50", "50%", 0.5]);
});

test("clamp to limits", () => {
    const { press } = draw({ defaultValue: 4, min: 1, max: 5 });

    expect([
        press("ArrowUp"),
        press("ArrowUp"),
        press("Home"),
        press("ArrowDown"),
        press("End"),
    ]).toEqual(["5", "5", "1", "1", "5"]);
});

test("snap to multiples from the lowest", () => {
    const { press } = draw({ defaultValue: 6, min: 2, step: 3, snapOnStep: true });

    expect([press("ArrowUp"), press("ArrowUp"), press("ArrowDown"), press("ArrowDown")]).toEqual([
        "8",
        "11",
        "8",
        "5",
    ]);
});

test("settle typed input", () => {
    const { type, blur, changed, committed, submitted } = draw({ min: 0, max: 50 });

    expect([type("7"), type("7."), type("72"), blur(), submitted()]).toEqual([
        "7",
        "7.",
        "72",
        "50",
        "50",
    ]);
    expect({ changed, committed }).toEqual({ changed: [7, 72, 50], committed: [50] });
});

test("ask for a number", () => {
    const { container, input, type, blur, committed } = draw({ defaultValue: 3 });
    const read = () => [
        input.value,
        input.getAttribute("aria-invalid"),
        container.querySelector<HTMLInputElement>("input[name=count]")?.validationMessage,
    ];
    type("abc");
    const typing = read();
    blur();
    const left = read();
    type("4");
    blur();
    const fixed = read();
    type("");
    blur();

    expect([typing, left, fixed, read(), committed]).toEqual([
        ["abc", null, ""],
        ["abc", "true", "Enter a number"],
        ["4", null, ""],
        ["", null, ""],
        [undefined, 4, undefined],
    ]);
});

test("keep the number of a required field", () => {
    const { type, blur, changed, committed, submitted } = draw({ defaultValue: 3, required: true });
    const cleared = [type(""), blur(), submitted()];
    const refused = [type("abc"), blur()];

    // give only numbers, writing the last one back once a person settles on none
    expect([cleared, refused, changed, committed]).toEqual([
        ["", "3", "3"],
        ["abc", "abc"],
        [],
        [3],
    ]);
});

test("read and write by locale", () => {
    const german = draw(
        { defaultValue: 1234.5, format: { style: "currency", currency: "EUR" } },
        "de",
    );
    const before = german.input.value;
    german.type("2.500,75");

    expect([before, german.blur(), german.committed]).toEqual([
        "1.234,50\u00a0€",
        "2.500,75\u00a0€",
        [2500.75],
    ]);
});

test("ignore a read-only field", () => {
    const { press, container, changed } = draw({ defaultValue: 2, disabled: true });
    const buttons = [...container.querySelectorAll("button")].map((button) => button.disabled);

    expect([press("ArrowUp"), buttons, changed]).toEqual(["2", [true, true], []]);
});

test("keep the input's digits", () => {
    expect([
        settle({ format: { style: "percent" } }, "12.5%"),
        settle({ format: { style: "percent" }, step: 0.005 }, "12.5%"),
        settle({ format: { style: "currency", currency: "USD" } }, "2.50075"),
        settle({}, "2.50075"),
        settle({ format: { maximumFractionDigits: 0 } }, "2.6"),
    ]).toEqual([
        ["13%", [0.13]],
        ["12.5%", [0.125]],
        ["$2.50", [2.5]],
        ["2.50075", [2.50075]],
        ["3", [3]],
    ]);
});

test("stop at the limit", async () => {
    await using simulation = testSimulation();
    const tab = new BrowserSimulation(simulation).environment("tab");
    const committed: (number | undefined)[] = [];
    const { container } = render(
        () => (
            <NumberField
                defaultValue={1}
                max={3}
                onValueCommitted={(value) => void committed.push(value)}
            />
        ),
        { environment: tab },
    );
    const button = container.querySelector("button");
    button?.dispatchEvent(
        new PointerEvent("pointerdown", { button: 0, bubbles: true, cancelable: true }),
    );
    flush();
    await simulation.jump(simulation.clock.now() + 60_000);

    expect([committed, button?.disabled]).toEqual([[3], true]);
});

test("convert units on input", () => {
    // record the unit and the number in the order they change
    const order: string[] = [];
    const { type, press } = draw({
        units: ["px", "rem", "%"],
        onUnitChange: (unit) => order.push(`unit ${unit}`),
        onValueChange: (value) => order.push(`value ${String(value)}`),
    });
    type("(8 + 4) * 2rem");
    const shown = press("Enter");
    type("12vw");

    // the unit changes once, before the number, the sum written in its unit and vw read as no number
    expect([order, shown]).toEqual([["unit rem", "value 24"], "24rem"]);
});

/** Drag the mark of a number field by distances in pixels. */
function dragBy(properties: NumberFieldProperties, distances: readonly number[]) {
    // press the mark
    const { container } = render(() => (
        <NumberField {...properties}>
            <NumberFieldPrefix label="X">X</NumberFieldPrefix>
            <NumberFieldInput />
        </NumberField>
    ));
    const input = present(container.querySelector<HTMLInputElement>("input[type=text]"), "input");
    const mark = present(container.querySelector("[role=presentation]"), "the mark");
    let clientX = 0;
    const send = (type: string) => {
        const options = { pointerId: 1, button: 0, clientX, bubbles: true, cancelable: true };
        mark.dispatchEvent(new PointerEvent(type, options));
        flush();

        return input.value;
    };
    send("pointerdown");

    // read the field after each move
    const moved = distances.map((distance) => {
        clientX += distance;

        return send("pointermove");
    });

    return { moved, released: send("pointerup") };
}

test("drag from the shown number during a write", () => {
    // collect the writes of an owner without an answer
    const written: number[] = [];
    const drag = dragBy(
        {
            required: true,
            value: 10,
            onValueChange: (value) => {
                written.push(value);

                return new Promise(() => {});
            },
        },
        [4, 6, 6, -2],
    );

    expect({ ...drag, written }).toEqual({
        moved: ["12", "15", "18", "17"],
        released: "17",
        written: [12, 15, 18, 17],
    });
});

test("set a previewed number once at the end of a drag", () => {
    // collect the previews and the writes
    const shown: (number | undefined)[] = [];
    const written: number[] = [];
    const drag = dragBy(
        {
            required: true,
            value: 10,
            max: 14,
            onHighlightChange: (value) => void shown.push(value),
            onValueChange: (value) => {
                written.push(value);

                return new Promise(() => {});
            },
        },
        [4, 6, -2],
    );

    expect({ ...drag, shown, written }).toEqual({
        moved: ["12", "14", "13"],
        released: "13",
        shown: [12, 14, 13, undefined],
        written: [13],
    });
});
