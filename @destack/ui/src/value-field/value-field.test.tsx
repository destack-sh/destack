import {
    type Bindable,
    BoxSides,
    Corners,
    type Dimension,
    type AutoLayout,
    type Shadow,
    type Size,
    type Stroke,
    type TextFormat,
    type Transition,
    type Typography,
} from "@destack/style";
import { ActionInput, type ActionType, type Choice } from "@destack/object";
import { type JsonValue, type Money, present, type Rating } from "@destack/schema";
import { expect, test } from "@destack/test";
import { createSignal, flush, type JSX } from "@destack/view";
import { render, stubPopovers } from "@destack/view/test";
import {
    ChoiceItems,
    ColorInput,
    CornersInput,
    DimensionInput,
    DurationInput,
    FilterStackInput,
    FontFeaturesInput,
    type InputProperties,
    type Mixed,
    AutoLayoutInput,
    MoneyInput,
    NumberInput,
    PaletteInput,
    RatingInput,
    RecurrenceInput,
    ShadowStackInput,
    SizeInput,
    StrokeInput,
    Shared,
    TextFormatInput,
    TransitionInput,
    TypographyInput,
    LinkInput,
    linkHref,
    ValueField,
    ValueInput,
} from "./index.ts";

/** Draw an input from a start, recording what it gives. */
function draw<Value extends JsonValue | undefined>(
    Input: (properties: InputProperties<Value>) => JSX.Element,
    start?: NoInfer<Value>,
) {
    const given: Value[] = [];
    const [shown, show] = createSignal<{ readonly value: Value | undefined }>({ value: start });
    const { container } = render(() => (
        <Input
            mixed={false}
            aria-label={undefined}
            disabled={false}
            value={shown().value}
            onValueChange={(next) => {
                given.push(next);
                show({ value: next });
            }}
        />
    ));
    const write = (text: string) => {
        const element = present(
            container.querySelector<HTMLInputElement | HTMLTextAreaElement>("input, textarea"),
            "the input",
        );
        element.value = text;
        element.dispatchEvent(new InputEvent("input", { bubbles: true }));
        flush();
    };

    return { container, given, type: write };
}

/** Draw the input of a value's kind, recording what it gives. */
function drawKind(type: ActionType, start?: JsonValue, choices: readonly Choice[] = []) {
    return draw<JsonValue | undefined>(
        (properties) => <ValueInput {...properties} type={type} choices={choices} />,
        start,
    );
}

test("edit text and numbers", () => {
    const text = drawKind({ kind: "text", form: "plain" });
    text.type("Lake");
    text.type("");
    const number = drawKind({ kind: "number", format: { style: "percent" } });
    number.type("25%");

    expect([text.given, number.given]).toEqual([["Lake", undefined], [0.25]]);
});

test("write and read typed durations", () => {
    // show 3h 30m, then type 90m, 2d, a negative hour and words
    const duration = drawKind({ kind: "duration", unit: "millisecond" }, 12_600_000);
    const input = present(duration.container.querySelector("input"), "the input");
    const shown = input.value;
    const enter = (text: string) => {
        duration.type(text);
        input.dispatchEvent(new KeyboardEvent("keydown", { key: "Enter", bubbles: true }));
        flush();

        return input.value;
    };
    const entered = ["90m", "2d", "-PT1H", "soon"].map(enter);

    // send the valid durations, and mark the invalid text
    expect({
        shown,
        entered,
        given: duration.given,
        invalid: input.getAttribute("aria-invalid"),
    }).toEqual({
        shown: "3h 30m",
        entered: ["1h 30m", "2d", "-PT1H", "soon"],
        given: [5_400_000, 172_800_000],
        invalid: "true",
    });
});

test("edit a struct's members and a variant's kind", () => {
    // give a point's x, then turn a box into a group, which drops the box's members
    const numbers = ["x", "y"].map((name) =>
        ActionInput.ofSchema(name, { type: "number", title: name }, "required"),
    );
    const struct = drawKind({ kind: "struct", members: numbers });
    struct.type("3");
    const geo = ActionInput.ofSchema(
        "geo",
        { enum: ["rectangle", "ellipse"], title: "geo" },
        "required",
    );
    const variant = drawKind(
        {
            kind: "variant",
            tag: "kind",
            kinds: [
                { value: "box", title: "Box", icon: "square", members: [geo] },
                { value: "group", title: "Group", icon: "group", members: [] },
            ],
            times: undefined,
        },
        { kind: "box", geo: "ellipse" },
    );
    const group = [...variant.container.querySelectorAll<HTMLElement>("button")].find(
        (each) => each.textContent === "Group",
    );
    present(group, "the group kind").click();
    flush();

    expect([struct.given, variant.given]).toEqual([[{ x: 3 }], [{ kind: "group" }]]);
});

test("keep the input a person types in while a struct's other members come and go", () => {
    // draw a struct of two texts, the second one focused
    const members = ["first", "last"].map((name) =>
        ActionInput.ofSchema(name, { type: "string", title: name }, "required"),
    );
    const [shown, show] = createSignal(members);
    const { container } = render(() => (
        <ValueInput
            type={{ kind: "struct", members: shown() }}
            value={{ first: "Ada", last: "Byron" }}
            mixed={false}
            aria-label={undefined}
            disabled={false}
            onValueChange={() => {}}
        />
    ));
    const inputs = () => [
        ...container.querySelectorAll<HTMLElement>("input:not([aria-hidden]), textarea"),
    ];
    const typed = present(inputs()[1], "the second input");
    typed.focus();

    // leave the first member out, then show it again
    show(members.slice(1));
    flush();
    const left = inputs();
    show(members);
    flush();
    const back = inputs();

    expect({
        counts: [left.length, back.length],
        isKept: [left[0] === typed, back[1] === typed],
        isFocused: document.activeElement === typed,
    }).toEqual({ counts: [1, 2], isKept: [true, true], isFocused: true });
});

test("leave hidden members out of a struct's inputs", () => {
    // show the width alone, and keep the points it never shows in the value
    const width = ActionInput.ofSchema("width", { type: "number", title: "width" }, "required");
    const points = new ActionInput({
        name: "points",
        label: "Points",
        presence: "required",
        type: { kind: "json", schema: { type: "array" } },
        isHidden: true,
    });
    const struct = drawKind({ kind: "struct", members: [width, points] }, { points: [0, 0] });
    struct.type("3");
    const inputs = [
        ...struct.container.querySelectorAll<HTMLInputElement>("input:not([aria-hidden])"),
    ].map((each) => each.getAttribute("aria-label") ?? each.labels?.[0]?.textContent);

    expect({ inputs, given: struct.given }).toEqual({
        inputs: ["Width"],
        given: [{ points: [0, 0], width: 3 }],
    });
});

test("toggle a list's choices", () => {
    // turn push on beside email, in the declared order
    const channels = { type: "array", items: { type: "string", enum: ["push", "email"] } };
    const choices = [
        { value: "push", title: "Push" },
        { value: "email", title: "Email" },
    ];
    const { container, given } = drawKind({ kind: "json", schema: channels }, ["email"], choices);
    const push = [...container.querySelectorAll<HTMLElement>("label")].find(
        (label) => label.textContent === "Push",
    );
    push?.querySelector<HTMLElement>("button")?.click();
    flush();

    expect(given).toEqual([["push", "email"]]);
});

test("switch choices on and off in their rows", () => {
    // turn push on, then email off, keeping the declared order
    const choices = [
        { value: "push", title: "Push" },
        { value: "email", title: "Email" },
    ];
    const { container, given } = draw<JsonValue | undefined>(
        (properties) => <ChoiceItems {...properties} choices={choices} />,
        ["email"],
    );
    const [push, email] = container.querySelectorAll<HTMLElement>("[role=switch]");
    present(push, "the switch of push").click();
    flush();
    present(email, "the switch of email").click();
    flush();

    expect(given).toEqual([["push", "email"], ["push"]]);
});

test("edit a boolean", () => {
    const { container, given } = drawKind({ kind: "boolean" }, true);
    container.querySelector<HTMLElement>("[role=switch], input[type=checkbox]")?.click();
    flush();

    expect(given).toEqual([false]);
});

test("pick a person", () => {
    stubPopovers();
    const people = [{ value: "a", title: "Ada" }];
    const { container, given, type } = drawKind({ kind: "person" }, "a", people);
    const shown = () => container.querySelector("input")?.value;
    const before = shown();
    type("Gr");
    const during = shown();
    type("");

    expect([before, during, shown(), given]).toEqual(["Ada", "Gr", "", [undefined]]);
});

test("edit a color", () => {
    stubPopovers();
    const { container, given } = draw(ColorInput, "#f76b15");

    // type a color into the row's own text, without opening the picker
    const field = present(
        container.querySelector<HTMLInputElement>("input[data-slot=color-field]"),
        "the color's text",
    );
    field.value = "#0090ff";
    field.dispatchEvent(new KeyboardEvent("keydown", { key: "Enter", bubbles: true }));
    flush();

    expect([field.value, given.at(-1)]).toEqual(["#0090ff", "#0090ff"]);
});

test("edit a palette", () => {
    stubPopovers();
    const { container, given } = draw<readonly string[]>(
        (properties) => <PaletteInput {...properties} minItems={2} maxItems={3} />,
        ["#e0eaff", "#241d9a"],
    );

    // adding repeats the last color up to the most, a swatch's popover moves its color and removes it
    press(container, "Add color");
    press(container, "Add color");
    press(container, "Color 1");
    press(document.body, "Move later", "Color 1");
    press(container, "Color 3");
    press(document.body, "Remove color", "Color 3");

    expect(given).toEqual([
        ["#e0eaff", "#241d9a", "#241d9a"],
        ["#241d9a", "#e0eaff", "#241d9a"],
        ["#241d9a", "#e0eaff"],
    ]);
});

test("edit a length", () => {
    stubPopovers();
    const { given, type } = draw(DimensionInput, px(12));
    type("16");

    expect(given).toEqual([px(16)]);
});

test("edit corner radii", () => {
    // set all four, then turn each one apart and change the top left
    stubPopovers();
    const { container, given } = draw(CornersInput, Corners.all(px(8)));
    fill(container, "All corners", "12");
    press(container, "Each corner");
    fill(container, "Top left", "0");

    expect(given).toEqual([Corners.all(px(12)), { ...Corners.all(px(12)), topLeft: px(0) }]);
});

test("draw a stroke outside the box", () => {
    stubPopovers();
    const start: Stroke = { color: "#000000", width: px(1), style: "solid", align: "inside" };
    const { container, given } = draw(StrokeInput, start);
    select(container, "Position", "Outside");

    expect(given).toEqual([{ ...start, align: "outside" }]);
});

test("edit shadows", () => {
    // start from one shadow, add another, turn the new one inward, then remove the old one
    stubPopovers();
    const old: Shadow = {
        color: "#00000033",
        offsetX: px(0),
        offsetY: px(1),
        blur: px(2),
        spread: px(0),
        inset: false,
    };
    const { container, given } = draw(ShadowStackInput, [old]);
    press(container, "Add shadow");
    const top = present(container.querySelector("[aria-label='Shadow 1']"), "the top shadow");
    select(top, "Kind", "Inner shadow");
    const isKept = container.querySelector("[aria-label='Shadow 1']") === top;
    press(container, "Remove Shadow 2");
    const added: Shadow = { ...old, offsetY: px(4), blur: px(12) };

    // expect each change, the top shadow's row kept as it changed
    expect({ given, isKept }).toEqual({
        given: [[added, old], [{ ...added, inset: true }, old], [{ ...added, inset: true }]],
        isKept: true,
    });
});

test("pick a typeface", () => {
    // declare two faces of one family in the document
    stubPopovers();
    const fonts = Object.getOwnPropertyDescriptor(document, "fonts");
    Object.defineProperty(document, "fonts", {
        configurable: true,
        value: new Set([
            { family: "Plex Mono", weight: "400", style: "normal", stretch: "normal" },
            { family: "Plex Mono", weight: "700", style: "normal", stretch: "normal" },
        ]),
    });
    const start: Typography = {
        fontFamily: ["sans-serif"],
        fontSize: { value: 1, unit: "rem" },
        fontWeight: 400,
        letterSpacing: px(0),
        lineHeight: 1.5,
    };
    const { container, given } = draw(TypographyInput, start);

    // pick the family, then read the weights its faces draw
    press(container, "Font family");
    present(document.querySelector<HTMLElement>('[data-value="Plex Mono"]'), "Plex Mono").click();
    flush();
    const weights = [
        ...container.querySelectorAll('select[aria-label="Weight"] option:not([value=""])'),
    ].map((option) => option.textContent);

    // search for a font the document lacks, then use it
    press(container, "Font family");
    const search = present(
        document.querySelector<HTMLInputElement>("[data-slot=command-input]"),
        "the font search",
    );
    search.value = "Inter Variable";
    search.dispatchEvent(new InputEvent("input", { bubbles: true }));
    flush();
    present(
        document.querySelector<HTMLElement>('[data-value="Inter Variable"]'),
        "the typed font",
    ).click();
    flush();
    Object.defineProperty(document, "fonts", present(fonts, "the document's fonts"));

    expect([given, weights]).toEqual([
        [
            { ...start, fontFamily: ["Plex Mono", "sans-serif"] },
            { ...start, fontFamily: ["Inter Variable"] },
        ],
        ["Regular", "Bold"],
    ]);
});

test("edit a duration", () => {
    stubPopovers();
    const start: Transition = {
        duration: { milliseconds: 200 },
        delay: {},
        timingFunction: [0, 0, 0.58, 1],
    };
    const { container, given } = draw(TransitionInput, start);
    fill(container, "Duration", "300");

    expect(given).toEqual([{ ...start, duration: { milliseconds: 300 } }]);
});

test("lay out children", () => {
    // turn the layout into a column, then pad every side
    stubPopovers();
    const start: AutoLayout = {
        direction: "row",
        gap: px(8),
        align: "start",
        justify: "start",
        isWrapping: false,
        padding: BoxSides.all(px(0)),
    };
    const { container, given } = draw(AutoLayoutInput, start);
    press(container, "Column");
    fill(container, "All sides", "16");

    expect(given).toEqual([
        { ...start, direction: "column" },
        { ...start, direction: "column", padding: BoxSides.all(px(16)) },
    ]);
});

test("size a box", () => {
    stubPopovers();
    const none = { kind: "none" } as const;
    const start: Size = {
        width: { kind: "fit" },
        height: { kind: "fit" },
        minWidth: none,
        maxWidth: none,
        minHeight: none,
        maxHeight: none,
    };
    const { container, given } = draw(SizeInput, start);

    // pick fill in the width's menu, then turn on its min width there
    press(container, "Width sizing");
    choose("Fill");
    press(container, "Width sizing");
    choose("Min width");

    expect(given).toEqual([
        { ...start, width: { kind: "fill" } },
        { ...start, width: { kind: "fill" }, minWidth: { kind: "length", length: px(100) } },
    ]);
});

test("cut text after some lines", () => {
    stubPopovers();
    const start: TextFormat = {
        align: "start",
        case: "none",
        decoration: "none",
        wrap: "wrap",
        truncation: { kind: "none" },
    };
    const { container, given } = draw(TextFormatInput, start);
    press(container, "Text settings");
    select(document, "Truncation", "Cut after lines");
    fill(container, "Lines", "3");

    expect(given).toEqual([
        { ...start, truncation: { kind: "lines", count: 1 } },
        { ...start, truncation: { kind: "lines", count: 3 } },
    ]);
});

test("add filters and features", () => {
    stubPopovers();
    const filters = draw(FilterStackInput, []);
    press(filters.container, "Add filter");
    const features = draw(FontFeaturesInput, {});
    const tag = present(
        features.container.querySelector<HTMLInputElement>("input[aria-label='New tag']"),
        "the new tag",
    );
    tag.value = "tnum";
    tag.dispatchEvent(new InputEvent("input", { bubbles: true }));
    flush();
    press(features.container, "Add");

    expect([filters.given, features.given]).toEqual([
        [[{ kind: "blur", radius: px(4) }]],
        [{ tnum: 1 }],
    ]);
});

test("edit a Temporal duration", () => {
    // change the hours, add minutes below them, then remove the hours
    stubPopovers();
    const { container, given } = draw(DurationInput, {
        hours: 1,
    });
    fill(container, "Amount", "2");
    press(container, "Add unit");
    const minutes = present(
        container.querySelectorAll<HTMLInputElement>("input[aria-label=Amount]")[1],
        "the minutes",
    );
    minutes.value = "30";
    minutes.dispatchEvent(new InputEvent("input", { bubbles: true }));
    flush();
    press(container, "Remove Hours");

    expect(given).toEqual([
        { hours: 2 },
        { hours: 2, minutes: 0 },
        { hours: 2, minutes: 30 },
        { minutes: 30 },
    ]);
});

test("carry fractional units", () => {
    stubPopovers();
    const { container, given } = draw(DurationInput, {
        hours: 1,
    });
    fill(container, "Amount", "1.5");

    expect(given).toEqual([{ hours: 1, minutes: 30 }]);
});

test("repeat on weekdays", () => {
    stubPopovers();
    const { container, given } = draw(RecurrenceInput, {
        frequency: "weekly",
    });
    fill(container, "Every", "2");
    press(container, "Monday");
    press(container, "Friday");
    fill(container, "Every", "1");

    expect(given).toEqual([
        { frequency: "weekly", interval: 2 },
        { frequency: "weekly", interval: 2, byDay: [{ day: 1 }] },
        { frequency: "weekly", interval: 2, byDay: [{ day: 1 }, { day: 5 }] },
        { frequency: "weekly", byDay: [{ day: 1 }, { day: 5 }] },
    ]);
});

test("edit money", () => {
    const start: Money = { amount: 1250, currency: "EUR" };
    stubPopovers();
    const { container, given } = draw(MoneyInput, start);
    fill(container, "Amount", "19.99");

    expect(given).toEqual([{ amount: 1999, currency: "EUR" }]);
});

test("rate by stars", () => {
    stubPopovers();
    const { container, given } = draw<Rating>(
        (properties) => <RatingInput {...properties} most={3} />,
        2,
    );
    const stars = container.querySelectorAll("[data-slot=toggle-group-item], button");
    press(container, "3 stars");
    press(container, "3 stars");

    expect({ stars: stars.length, given }).toEqual({ stars: 3, given: [3, 0] });
});

test("edit a web address, an email address and a phone number", () => {
    stubPopovers();
    const typed = {
        url: ["example", " https://example.com/notes ", ""],
        email: ["mail@", "mail@destack.test", ""],
        phone: ["call me", "+41 44 668 18 00", ""],
    } as const;

    // give each text once it parses as its kind, and none once cleared
    const given = (["url", "email", "phone"] as const).map((kind) => {
        const drawn = draw<string | undefined>((input) => <LinkInput {...input} kind={kind} />);
        const input = present(drawn.container.querySelector("input"), `the ${kind}`);
        for (const text of typed[kind]) {
            input.value = text;
            input.dispatchEvent(new InputEvent("input", { bubbles: true }));
            flush();
        }

        return [input.type, ...drawn.given];
    });

    expect(given).toEqual([
        ["url", "https://example.com/notes", undefined],
        ["email", "mail@destack.test", undefined],
        ["tel", "+41 44 668 18 00", undefined],
    ]);
});

test("open a link to each kind's address", () => {
    expect([
        linkHref("url", "https://example.com/notes"),
        linkHref("email", "mail@destack.test"),
        linkHref("phone", "+41 (44) 668-18-00"),
    ]).toEqual(["https://example.com/notes", "mailto:mail@destack.test", "tel:+41446681800"]);
});

test("reset to inherited", () => {
    // start unset, with half in force
    const { container, given, type } = drawLabelled<number>(
        { label: "Opacity", start: undefined, inherited: 0.5 },
        (input) => <NumberInput {...input} format={{ style: "percent" }}></NumberInput>,
    );
    const seen = () => ({
        state: container.querySelector("[data-slot=field]")?.getAttribute("data-state"),
        shown: container.querySelector("input")?.value,
        reset: buttonNames(container).includes("Reset Opacity"),
    });
    const unset = seen();

    // give a quarter, then reset it to the half in force, the press taking the focus
    type("25%");
    const set = seen();
    container.querySelector("input")?.blur();
    press(container, "Reset Opacity");

    expect([unset, set, seen(), given]).toEqual([
        { state: "unset", shown: "50%", reset: false },
        { state: "set", shown: "25%", reset: true },
        { state: "unset", shown: "50%", reset: false },
        [0.25, undefined],
    ]);
});

test("show mixed values in their input", () => {
    // show mixed values as a placeholder, then type one
    const { container, given, type } = drawLabelled<JsonValue | undefined>(
        { label: "Title", start: undefined, mixed: true, inherited: "Sea" },
        (input) => <ValueInput {...input} type={{ kind: "text", form: "plain" }} />,
    );
    const input = present(container.querySelector("input"), "the input");
    const label = container.querySelector("label")?.getAttribute("for");
    const before = {
        value: input.value,
        placeholder: input.placeholder,
        isNamed: label === input.id,
        state: container.querySelector("[data-state]")?.getAttribute("data-state"),
    };
    type("Lake");

    expect([before, given]).toEqual([
        { value: "", placeholder: "Mixed", isNamed: true, state: "mixed" },
        ["Lake"],
    ]);
});

test("share alike values by member", () => {
    // a point, and a shape that is a box or a line
    const number: ActionType = { kind: "number" };
    const point: ActionType = {
        kind: "struct",
        members: [member("x", number), member("y", number)],
    };
    const shape: ActionType = {
        kind: "variant",
        tag: "kind",
        kinds: [
            { value: "box", title: "Box", members: [member("width", number)] },
            { value: "line", title: "Line", members: [member("end", point)] },
        ],
        times: undefined,
    };

    expect(
        [
            Shared.of(
                [
                    { x: 1, y: 2 },
                    { y: 2, x: 1 },
                ],
                point,
            ),
            Shared.of([undefined, undefined], number),
            Shared.of([1, 2], number),
            Shared.of([undefined, 1], number),
            Shared.of(
                [
                    { x: 1, y: 2 },
                    { x: 3, y: 2 },
                ],
                point,
            ),
            Shared.of([{ x: 1, y: 2 }, undefined], point),
            Shared.of(
                [
                    { kind: "line", end: { x: 1, y: 2 } },
                    { kind: "line", end: { x: 1, y: 3 } },
                ],
                shape,
            ),
            Shared.of(
                [
                    { kind: "box", width: 1 },
                    { kind: "line", end: { x: 1, y: 2 } },
                ],
                shape,
            ),
        ].map(({ value, mixed }) => ({ value, mixed })),
    ).toEqual([
        { value: { x: 1, y: 2 }, mixed: false },
        { value: undefined, mixed: false },
        { value: undefined, mixed: true },
        { value: undefined, mixed: true },
        { value: { y: 2 }, mixed: { x: true } },
        { value: undefined, mixed: true },
        { value: { kind: "line", end: { x: 1 } }, mixed: { end: { y: true } } },
        { value: undefined, mixed: true },
    ]);
});

test("add a stroke", () => {
    const { container, given } = drawLabelled<Stroke>(
        { label: "Stroke", layout: "fieldset", start: undefined, inherited: undefined },
        (input) => <StrokeInput {...input} />,
    );
    const before = [...container.querySelectorAll("input, select")].length;
    press(container, "Add Stroke");

    expect([before, given]).toEqual([
        0,
        [{ color: "#000000", width: px(1), style: "solid", align: "inside" }],
    ]);
});

test("show unbound types", () => {
    const { container } = drawLabelled<Bindable<Typography>>(
        { label: "Type", layout: "fieldset", start: undefined, inherited: undefined },
        (input) => <TypographyInput {...input} />,
    );

    // the value inside hands its add action to the binding's legend, which draws the only legend
    expect(
        [...container.querySelectorAll("legend")].map((legend) =>
            [...legend.querySelectorAll("button")].map((button) =>
                button.getAttribute("aria-label")?.replaceAll(/[\u2068\u2069]/gu, ""),
            ),
        ),
    ).toEqual([["Bind to token", "Add Type"]]);
});

test("reset composite values", () => {
    const { container, given } = drawLabelled<Corners>(
        { label: "Corners", layout: "fieldset", start: Corners.all(px(8)), inherited: undefined },
        (input) => <CornersInput {...input} />,
    );
    const legend = present(container.querySelector("legend"), "the legend");
    const isInLegend = buttonNames(legend).includes("Reset Corners");
    press(container, "Reset Corners");

    expect([isInLegend, given]).toEqual([true, [undefined]]);
});

/** Read a required member of a type, labelled by its name. */
function member(name: string, type: ActionType): ActionInput {
    return new ActionInput({ name, label: name, presence: "required", type });
}

/** Draw a labelled value's field from a start and the value in force, recording what it gives. */
function drawLabelled<Value extends JsonValue | undefined>(
    options: {
        readonly label: string;
        readonly layout?: "control" | "fieldset";
        readonly start: Value | undefined;
        readonly mixed?: Mixed;
        readonly inherited: Value | undefined;
    },
    input: (properties: InputProperties<Value>) => JSX.Element,
) {
    stubPopovers();
    const given: (Value | undefined)[] = [];
    const [shown, show] = createSignal<{
        readonly value: Value | undefined;
        readonly mixed: Mixed;
    }>({ value: options.start, mixed: options.mixed ?? false });
    const { container } = render(() => (
        <ValueField
            label={options.label}
            layout={options.layout}
            value={shown().value}
            mixed={shown().mixed}
            inherited={options.inherited}
            onValueChange={(next) => {
                given.push(next);
                show({ value: next, mixed: false });
            }}
            onReset={() => {
                given.push(undefined);
                show({ value: undefined, mixed: false });
            }}
        >
            {input}
        </ValueField>
    ));
    const type = (text: string) => {
        const element = present(container.querySelector("input"), "the input");
        element.focus();
        element.value = text;
        element.dispatchEvent(new InputEvent("input", { bubbles: true }));
        flush();
    };

    return { container, given, type };
}

/** List the names of the buttons inside an element. */
function buttonNames(root: Element): string[] {
    return [...root.querySelectorAll("button")].map((button) => nameOf(button));
}

/** A length in pixels. */
function px(value: number): Dimension {
    return { value, unit: "px" };
}

/** Type a number into the number field of a name, or into the input inside it. */
function fill(root: Element, label: string, text: string): void {
    const field = present(root.querySelector(`[aria-label="${label}"]`), `the field ${label}`);
    const input = present(
        field instanceof HTMLInputElement ? field : field.querySelector("input"),
        `the input ${label}`,
    );
    input.value = text;
    input.dispatchEvent(new InputEvent("input", { bubbles: true }));
    flush();
}

/** Choose an item of the open menu by its text. */
function choose(text: string): void {
    const items = [...document.querySelectorAll<HTMLElement>("[role^=menuitem]")];
    present(
        items.find((item) => item.textContent.trim() === text),
        `the menu item ${text}`,
    ).click();
    flush();
}

/** Choose an option by text in a select, found by name or label. */
function select(root: ParentNode, label: string, text: string): void {
    const element = present(
        [...root.querySelectorAll("select")].find(
            (each) =>
                each.getAttribute("aria-label") === label ||
                [...each.labels].some((name) => name.textContent === label),
        ),
        `the select ${label}`,
    );
    for (const option of element.options) {
        option.selected = option.textContent === text;
    }
    element.dispatchEvent(new Event("change", { bubbles: true }));
    flush();
}

/** Read a button's name without the marks that isolate a number in it. */
function nameOf(button: HTMLButtonElement): string {
    return (button.getAttribute("aria-label") ?? button.textContent).replaceAll(
        /[\u2066-\u2069]/gu,
        "",
    );
}

/** Press the button of a name, inside the popover of another name where one is given. */
function press(root: Element, label: string, popover?: string): void {
    const scope =
        popover === undefined
            ? root
            : present(
                  root.querySelector(`[data-slot=popover-content][aria-label="${popover}"]`),
                  `the popover of ${popover}`,
              );
    const buttons = [...scope.querySelectorAll<HTMLButtonElement>("button")];
    present(
        buttons.find((each) => nameOf(each) === label),
        `the button ${label}`,
    ).click();
    flush();
}
