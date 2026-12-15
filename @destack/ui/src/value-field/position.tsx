import { t } from "@destack/locale";
import { Choice } from "@destack/object";
import {
    Constraint,
    ConstraintKind,
    HORIZONTAL_CONSTRAINTS,
    Position,
    POSITION_KINDS,
    PositionKind,
    VERTICAL_CONSTRAINTS,
} from "@destack/style";
import * as style from "@destack/style";
import { type JSX, Show, useLocale } from "@destack/view";
import { FieldGroup } from "../field/field.tsx";
import { ConstraintField } from "../constraint-field/index.ts";
import { DimensionInput, NumberInput } from "./dimension.tsx";
import { ValueSet, valueStyles, choices } from "./group.tsx";
import { type InputProperties, ChoiceInput } from "./input.tsx";
import { NumberFieldInput, NumberFieldPrefix } from "../number-field/index.ts";

/** The choices of the value's parts. */
const CHOICES = {
    kind: choices(PositionKind.options, POSITION_KINDS),
    x: choices(ConstraintKind.options, HORIZONTAL_CONSTRAINTS),
    y: choices(ConstraintKind.options, VERTICAL_CONSTRAINTS),
};

/** The two edges and the middle of each axis, each with its mark, as design tools letter them. */
const EDGES = {
    x: {
        start: { mark: "L", name: t.context("label")`Left` },
        end: { mark: "R", name: t.context("label")`Right` },
        center: { mark: "±", name: t.context("label")`Offset across` },
    },
    y: {
        start: { mark: "T", name: t.context("label")`Top` },
        end: { mark: "B", name: t.context("label")`Bottom` },
        center: { mark: "±", name: t.context("label")`Offset down` },
    },
} as const;

/** Render the input of a position: its placement, its constraints, and their offsets. */
export function PositionInput(properties: InputProperties<Position>): JSX.Element {
    // read the position, the one CSS starts from where none is given
    const locale = useLocale();
    const position = (): Position => properties.value ?? Position.initial;
    const change = (next: Partial<Position>): void =>
        properties.onValueChange({ ...position(), ...next });

    // start an axis at a kind's own offsets, keeping the axis as it is while its kind stays
    const constrain = (axis: "x" | "y", kind: ConstraintKind): Constraint => {
        const current = position()[axis];

        return current.kind === kind ? current : Constraint.of(kind);
    };

    return (
        <ValueSet label={properties.label} aria-label={properties["aria-label"]}>
            {/* How it is placed */}
            <FieldGroup columns={1}>
                <ChoiceInput
                    mixed={properties.mixed}
                    aria-label={locale().render(t.context("label")`Placement`)}
                    required
                    disabled={properties.disabled}
                    choices={CHOICES.kind.map((each) => Choice.of(each, locale()))}
                    value={position().kind}
                    onValueChange={(next) => change({ kind: PositionKind.parse(next) })}
                />
            </FieldGroup>

            {/* The constraint of each axis, beside the box that pins its edges */}
            <FieldGroup columns={2}>
                <div {...style.attrs(valueStyles.group)}>
                    <ChoiceInput
                        mixed={properties.mixed}
                        aria-label={locale().render(t.context("label")`Across`)}
                        required
                        disabled={properties.disabled}
                        choices={CHOICES.x.map((each) => Choice.of(each, locale()))}
                        value={position().x.kind}
                        onValueChange={(next) =>
                            change({ x: constrain("x", ConstraintKind.parse(next)) })
                        }
                    />
                    <ChoiceInput
                        mixed={properties.mixed}
                        aria-label={locale().render(t.context("label")`Down`)}
                        required
                        disabled={properties.disabled}
                        choices={CHOICES.y.map((each) => Choice.of(each, locale()))}
                        value={position().y.kind}
                        onValueChange={(next) =>
                            change({ y: constrain("y", ConstraintKind.parse(next)) })
                        }
                    />
                </div>
                <ConstraintField
                    aria-label={properties["aria-label"]}
                    disabled={properties.disabled}
                    value={{ x: position().x.kind, y: position().y.kind }}
                    onValueChange={(next) =>
                        change({ x: constrain("x", next.x), y: constrain("y", next.y) })
                    }
                />
            </FieldGroup>

            {/* The offsets of both axes, flowing two to a row */}
            <FieldGroup columns={2}>
                <OffsetsInput
                    axis="x"
                    value={position().x}
                    disabled={properties.disabled}
                    onValueChange={(x) => change({ x })}
                />
                <OffsetsInput
                    axis="y"
                    value={position().y}
                    disabled={properties.disabled}
                    onValueChange={(y) => change({ y })}
                />
            </FieldGroup>
        </ValueSet>
    );
}

/** Render the offsets of one axis: from an edge, both edges, the middle, or shares. */
function OffsetsInput(properties: {
    /** The axis. */
    readonly axis: "x" | "y";
    /** The axis's constraint. */
    readonly value: Constraint;
    /** Whether it takes no input. */
    readonly disabled: boolean | undefined;
    /** Handle the offsets changing. */
    readonly onValueChange: (value: Constraint) => void;
}): JSX.Element {
    // read the constraint by its kind
    const locale = useLocale();
    const name = (key: "start" | "end" | "center"): string =>
        locale().render(EDGES[properties.axis][key].name);
    const mark = (key: "start" | "end" | "center"): string => EDGES[properties.axis][key].mark;
    const pinned = () => {
        const constraint = properties.value;

        return constraint.kind === "start" || constraint.kind === "end" ? constraint : undefined;
    };
    const centered = () => (properties.value.kind === "center" ? properties.value : undefined);
    const both = () => (properties.value.kind === "both" ? properties.value : undefined);
    const shares = () => (properties.value.kind === "scale" ? properties.value : undefined);

    return (
        <>
            {/* An offset from one edge */}
            <Show when={pinned()}>
                {(edge) => (
                    <DimensionInput
                        mixed={false}
                        aria-label={name(edge().kind)}
                        disabled={properties.disabled}
                        value={edge().offset}
                        onValueChange={(offset) => properties.onValueChange({ ...edge(), offset })}
                    >
                        <NumberFieldPrefix>{mark(edge().kind)}</NumberFieldPrefix>
                        <NumberFieldInput />
                    </DimensionInput>
                )}
            </Show>

            {/* An offset from the middle */}
            <Show when={centered()}>
                {(middle) => (
                    <DimensionInput
                        mixed={false}
                        aria-label={name("center")}
                        disabled={properties.disabled}
                        value={middle().offset}
                        onValueChange={(offset) =>
                            properties.onValueChange({ ...middle(), offset })
                        }
                    >
                        <NumberFieldPrefix>{mark("center")}</NumberFieldPrefix>
                        <NumberFieldInput />
                    </DimensionInput>
                )}
            </Show>

            {/* Insets from both edges */}
            <Show when={both()}>
                {(insets) => (
                    <>
                        <DimensionInput
                            mixed={false}
                            aria-label={name("start")}
                            disabled={properties.disabled}
                            value={insets().start}
                            onValueChange={(start) =>
                                properties.onValueChange({ ...insets(), start })
                            }
                        >
                            <NumberFieldPrefix>{mark("start")}</NumberFieldPrefix>
                            <NumberFieldInput />
                        </DimensionInput>
                        <DimensionInput
                            mixed={false}
                            aria-label={name("end")}
                            disabled={properties.disabled}
                            value={insets().end}
                            onValueChange={(end) => properties.onValueChange({ ...insets(), end })}
                        >
                            <NumberFieldPrefix>{mark("end")}</NumberFieldPrefix>
                            <NumberFieldInput />
                        </DimensionInput>
                    </>
                )}
            </Show>

            {/* Shares of the container before each edge */}
            <Show when={shares()}>
                {(scale) => (
                    <>
                        <NumberInput
                            mixed={false}
                            aria-label={name("start")}
                            min={0}
                            max={1}
                            step={0.01}
                            format={{ style: "percent" }}
                            disabled={properties.disabled}
                            value={scale().start}
                            onValueChange={(start) =>
                                properties.onValueChange({ ...scale(), start })
                            }
                        >
                            <NumberFieldPrefix>{mark("start")}</NumberFieldPrefix>
                            <NumberFieldInput />
                        </NumberInput>
                        <NumberInput
                            mixed={false}
                            aria-label={name("end")}
                            min={0}
                            max={1}
                            step={0.01}
                            format={{ style: "percent" }}
                            disabled={properties.disabled}
                            value={scale().end}
                            onValueChange={(end) => properties.onValueChange({ ...scale(), end })}
                        >
                            <NumberFieldPrefix>{mark("end")}</NumberFieldPrefix>
                            <NumberFieldInput />
                        </NumberInput>
                    </>
                )}
            </Show>
        </>
    );
}
