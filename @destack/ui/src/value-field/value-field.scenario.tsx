import type { Fill, Paint } from "@destack/style";
import { t } from "@destack/locale";
import { field } from "@destack/object";
import {
    type DateRange,
    type Duration,
    JsonValue,
    type Money,
    type Rating,
    type RecurrenceRule,
    Timing,
    toJsonSchema,
} from "@destack/schema";
import { defineScenario } from "@destack/scenario";
import * as style from "@destack/style";
import { space } from "@destack/theme/tokens.stylex";
import { createSignal, useLocale } from "@destack/view";
import { viewInteraction } from "@destack/view/scenario";
import { Field, FieldLabel } from "../field/index.ts";
import { ColorInput, PaletteInput } from "./color.tsx";
import { DurationInput } from "./duration.tsx";
import { MoneyInput } from "./money.tsx";
import { FillStackInput, PaintInput } from "./paint.tsx";
import { DateRangeInput } from "./range.tsx";
import { RatingInput } from "./rating.tsx";
import { RecurrenceInput } from "./recurrence.tsx";
import { LinkInput } from "./link.tsx";
import { Value } from "./value.tsx";
import { ValueField, ValueInput } from "./value-field.tsx";

/** The styles of the examples. */
const styles = style.create({
    form: {
        display: "grid",
        gap: space[4],
        width: "100%",
        maxWidth: "22rem",
    },
});

/** The people a person picks from. */
const PEOPLE = ["Ada", "Grace", "Barbara"].map((name) => ({ value: name, title: name }));

/** The JSON schema of a timing, which takes the kit's timing input. */
const TIMING_SCHEMA = JsonValue.object(toJsonSchema(Timing));

/** The input of each kind of value, with what it gives. */
export const valueFieldKinds = defineScenario({
    of: ValueInput,
    name: "kinds",
    layout: "padded",
    render: (properties) => {
        // keep what the inputs give
        const [given, setGiven] = createSignal<Readonly<Record<string, JsonValue | undefined>>>({
            share: 0.25,
            pinned: true,
            person: "Ada",
            repeat: {
                timing: "calendar",
                rule: { frequency: "weekly", interval: 3, byDay: [{ day: 1 }, { day: 3 }] },
                startsOn: "2026-03-23",
                at: "09:00",
                timezone: "UTC",
            },
        });
        const of = (name: string) => ({
            get disabled() {
                return properties.disabled;
            },
            get value() {
                return given()[name];
            },
            onValueChange: (value: JsonValue | undefined) =>
                setGiven((current) => ({ ...current, [name]: value })),
        });

        return (
            <div {...style.attrs(styles.form)}>
                <Field>
                    <FieldLabel>Title</FieldLabel>
                    <ValueInput
                        mixed={false}
                        aria-label={undefined}
                        type={{ kind: "text", form: "plain" }}
                        {...of("title")}
                    />
                </Field>
                <Field>
                    <FieldLabel>Share</FieldLabel>
                    <ValueInput
                        mixed={false}
                        aria-label={undefined}
                        type={{
                            kind: "number",
                            minimum: 0,
                            maximum: 1,
                            step: 0.05,
                            format: { style: "percent" },
                        }}
                        {...of("share")}
                    />
                </Field>
                <Field orientation="horizontal">
                    <FieldLabel>Pinned</FieldLabel>
                    <ValueInput
                        mixed={false}
                        aria-label={undefined}
                        type={{ kind: "boolean" }}
                        {...of("pinned")}
                    />
                </Field>
                <Field>
                    <FieldLabel>Due</FieldLabel>
                    <ValueInput
                        mixed={false}
                        aria-label={undefined}
                        type={{ kind: "time", unit: "millisecond", precision: "minute" }}
                        {...of("due")}
                    />
                </Field>
                <Field>
                    <FieldLabel>State</FieldLabel>
                    <ValueInput
                        mixed={false}
                        aria-label={undefined}
                        type={{
                            kind: "choice",
                            choices: [{ value: "open" }, { value: "done" }],
                            machine: undefined,
                        }}
                        choices={[
                            { value: "open", title: "Open" },
                            { value: "done", title: "Done" },
                        ]}
                        {...of("state")}
                    />
                </Field>
                <Field>
                    <FieldLabel>Person</FieldLabel>
                    <ValueInput
                        mixed={false}
                        aria-label={undefined}
                        type={{ kind: "person" }}
                        choices={PEOPLE}
                        {...of("person")}
                    />
                </Field>
                <Field>
                    <FieldLabel>Repeat</FieldLabel>
                    <ValueInput
                        mixed={false}
                        aria-label={undefined}
                        type={{ kind: "json", schema: TIMING_SCHEMA }}
                        {...of("repeat")}
                    />
                </Field>
                <output>{JSON.stringify(given())}</output>
            </div>
        );
    },
});

/** A point on a canvas. */
const POINT = field.struct({
    x: field.number().labeled(t.context("label")`X`),
    y: field.number().labeled(t.context("label")`Y`),
});

/** The fields of a shape on a canvas: where it sits, and its form. */
const SHAPE = {
    position: POINT.labeled(t.context("label")`position`),
    form: field
        .variant({
            box: {
                title: t.context("option")`Box`,
                icon: "square",
                members: {
                    geo: field
                        .enum({
                            rectangle: { title: t.context("option")`Rectangle` },
                            ellipse: { title: t.context("option")`Ellipse` },
                        })
                        .labeled(t.context("label")`geometry`),
                },
            },
            arrow: {
                title: t.context("option")`Arrow`,
                icon: "move-up-right",
                members: { end: POINT.labeled(t.context("label")`end`) },
            },
            group: { title: t.context("option")`Group`, icon: "group", members: {} },
        })
        .labeled(t.context("label")`form`),
};

/** The inputs of a shape's position and form, a struct and a variant, beside how they read. */
export const valueFieldStructure = defineScenario({
    of: ValueInput,
    name: "structure",
    layout: "padded",
    render: (properties) => {
        // keep what the inputs give
        const locale = useLocale();
        const [given, setGiven] = createSignal<Readonly<Record<string, JsonValue | undefined>>>({
            position: { x: 120, y: 48 },
            form: { kind: "box", geo: "ellipse" },
        });

        return (
            <div {...style.attrs(styles.form)}>
                {Object.entries(SHAPE).map(([name, each]) => {
                    const input = each.actionInput(name);

                    return (
                        <>
                            <ValueField<JsonValue | undefined>
                                mixed={false}
                                label={input.title(locale())}
                                value={given()[name]}
                                onValueChange={(value) =>
                                    setGiven((current) => ({ ...current, [name]: value }))
                                }
                            >
                                {(control) => (
                                    <ValueInput
                                        {...control}
                                        type={input.type}
                                        disabled={properties.disabled}
                                    />
                                )}
                            </ValueField>
                            <Value type={each.valueType} value={given()[name]} />
                        </>
                    );
                })}
            </div>
        );
    },
});

/** Turn a shape's box into an arrow, which asks for its end. */
export const valueFieldChangeStructureKind = defineScenario({
    of: ValueInput,
    interaction: viewInteraction,
    name: "changeStructureKind",
    from: valueFieldStructure,
    parameters: {},
    when: [{ click: { role: "radio", name: "Arrow" } }],
    then: [{ count: { text: "End" }, is: 1 }],
});

/** The inputs of a card's paints, from a color to its fill's layers. */
export const valueFieldPaints = defineScenario({
    of: ValueField,
    name: "paints",
    layout: "padded",
    render: (properties) => {
        // keep what the inputs give
        const [label, setLabel] = createSignal<string | undefined>("#f76b15");
        const [palette, setPalette] = createSignal<readonly string[] | undefined>([
            "#e0eaff",
            "#241d9a",
            "#f75092",
        ]);
        const [card, setCard] = createSignal<Paint | undefined>({
            kind: "solid",
            color: "#ffffff",
        });
        const [background, setBackground] = createSignal<Fill[] | undefined>([
            { paint: { kind: "solid", color: "#24159a33" }, blend: "multiply", isVisible: true },
            { paint: { kind: "solid", color: "#fffdf7" }, blend: "normal", isVisible: true },
        ]);

        return (
            <div {...style.attrs(styles.form)}>
                <ValueField
                    mixed={false}
                    label="Label"
                    disabled={properties.disabled}
                    value={label()}
                    onValueChange={setLabel}
                    onReset={() => setLabel(undefined)}
                >
                    {(input) => <ColorInput {...input} />}
                </ValueField>
                <ValueField
                    mixed={false}
                    label="Palette"
                    disabled={properties.disabled}
                    value={palette()}
                    onValueChange={setPalette}
                    onReset={() => setPalette(undefined)}
                >
                    {(input) => <PaletteInput {...input} minItems={2} maxItems={5} />}
                </ValueField>
                <ValueField
                    mixed={false}
                    label="Card"
                    disabled={properties.disabled}
                    value={card()}
                    onValueChange={setCard}
                    onReset={() => setCard(undefined)}
                >
                    {(input) => <PaintInput {...input} />}
                </ValueField>
                <ValueField
                    mixed={false}
                    label="Background"
                    layout="fieldset"
                    disabled={properties.disabled}
                    value={background()}
                    onValueChange={setBackground}
                    onReset={() => setBackground(undefined)}
                >
                    {(input) => <FillStackInput {...input} />}
                </ValueField>
                <output>
                    {JSON.stringify({
                        label: label(),
                        palette: palette(),
                        card: card(),
                        background: background(),
                    })}
                </output>
            </div>
        );
    },
});

/** The inputs of a project's plan, from its dates to its budget. */
export const valueFieldPlan = defineScenario({
    of: ValueField,
    name: "plan",
    layout: "padded",
    render: (properties) => {
        // keep what the inputs give, starting from a December launch
        const [dates, setDates] = createSignal<DateRange | undefined>({
            from: "2026-12-01",
            to: "2026-12-18",
        });
        const [estimate, setEstimate] = createSignal<Duration | undefined>({ days: 3, hours: 4 });
        const [review, setReview] = createSignal<RecurrenceRule | undefined>({
            frequency: "weekly",
            byDay: [{ day: 1 }, { day: 4 }],
        });
        const [budget, setBudget] = createSignal<Money | undefined>({
            amount: 480000,
            currency: "EUR",
        });
        const [priority, setPriority] = createSignal<Rating | undefined>(4);
        const [brief, setBrief] = createSignal<string | undefined>("https://example.com/launch");

        return (
            <div {...style.attrs(styles.form)}>
                <ValueField
                    mixed={false}
                    label="Dates"
                    disabled={properties.disabled}
                    value={dates()}
                    onValueChange={setDates}
                    onReset={() => setDates(undefined)}
                >
                    {(input) => <DateRangeInput {...input} />}
                </ValueField>
                <ValueField
                    mixed={false}
                    label="Estimate"
                    disabled={properties.disabled}
                    value={estimate()}
                    onValueChange={setEstimate}
                    onReset={() => setEstimate(undefined)}
                >
                    {(input) => <DurationInput {...input} />}
                </ValueField>
                <ValueField
                    mixed={false}
                    label="Review"
                    disabled={properties.disabled}
                    value={review()}
                    onValueChange={setReview}
                    onReset={() => setReview(undefined)}
                >
                    {(input) => <RecurrenceInput {...input} />}
                </ValueField>
                <ValueField
                    mixed={false}
                    label="Budget"
                    disabled={properties.disabled}
                    value={budget()}
                    onValueChange={setBudget}
                    onReset={() => setBudget(undefined)}
                >
                    {(input) => <MoneyInput {...input} />}
                </ValueField>
                <ValueField
                    mixed={false}
                    label="Priority"
                    disabled={properties.disabled}
                    value={priority()}
                    onValueChange={setPriority}
                    onReset={() => setPriority(undefined)}
                >
                    {(input) => <RatingInput {...input} most={5} />}
                </ValueField>
                <ValueField<string | undefined>
                    mixed={false}
                    label="Brief"
                    disabled={properties.disabled}
                    value={brief()}
                    onValueChange={setBrief}
                    onReset={() => setBrief(undefined)}
                >
                    {(input) => <LinkInput {...input} kind="url" />}
                </ValueField>
                <output>
                    {JSON.stringify({
                        dates: dates(),
                        estimate: estimate(),
                        review: review(),
                        budget: budget(),
                        priority: priority(),
                        brief: brief(),
                    })}
                </output>
            </div>
        );
    },
});
