import { type Message, t } from "@destack/locale";
import { defineScenario } from "@destack/scenario";
import type { JsonObject, JsonValue, schema } from "@destack/schema";
import {
    BoxSides,
    Corners,
    FillStack,
    FilterStack,
    Layout,
    Motion,
    Opacity,
    Overflow,
    Position,
    ShadowStack,
    Size,
    Stroke,
    TextFormat,
    Transform,
    Typography,
} from "@destack/style";
import * as style from "@destack/style";
import { createSignal, type JSX, useLocale } from "@destack/view";
import { MotionField } from "../motion-field/index.ts";
import {
    CornersInput,
    FillStackInput,
    FilterStackInput,
    type InputProperties,
    LayoutInput,
    OpacityInput,
    OverflowInput,
    PositionInput,
    ShadowStackInput,
    SizeInput,
    StrokeInput,
    TextFormatInput,
    TransformInput,
    TypographyInput,
    Shared,
    ValueField,
    type ValueLayout,
} from "./index.ts";
import {
    FieldGroup,
    FieldLegend,
    FieldSeparator,
    FieldSet,
    FieldSizeContext,
} from "../field/index.ts";

/** The styles of the examples. */
const styles = style.create({
    panel: {
        width: "100%",
        maxWidth: "20rem",
    },
});

/** A card's design in sections, from its position to its motion, as a design tool's panel. */
export const valueFieldDesign = defineScenario({
    of: ValueField,
    name: "design",
    description: t`A card's design in sections, from its position to its motion, as a design tool's panel.`,
    layout: "padded",
    render: () => <DesignPanel objects={[CARD]} />,
});

/** A card and a popover edited at once, the values they hold apart shown as mixed. */
export const valueFieldSelection = defineScenario({
    of: ValueField,
    name: "selection",
    description: t`A card and a popover edited at once, the values they hold apart shown as mixed.`,
    layout: "padded",
    render: () => <DesignPanel objects={[CARD, POPOVER]} />,
});

/** A raised card bound to the theme. */
const CARD: JsonObject = {
    corners: Corners.all("{radius.3}"),
    layout: {
        direction: "column",
        gap: "{space.2}",
        align: "start",
        justify: "start",
        isWrapping: false,
        padding: { ...BoxSides.all("{space.4}"), top: { value: 24, unit: "px" } },
    },
    fill: [
        {
            paint: { kind: "solid", color: "{color.card}" },
            blend: "normal",
            isVisible: true,
        },
    ],
    stroke: {
        color: "{color.border}",
        width: "{stroke.border}",
        style: "solid",
        align: "inside",
    },
    shadows: "{shadow.raised}",
    backdrop: [{ kind: "blur", radius: { value: 16, unit: "px" } }],
    opacity: 0.96,
};

/** A popover beside the card: square, on the popover's color, without a backdrop. */
const POPOVER: JsonObject = {
    ...CARD,
    corners: Corners.all("{radius.2}"),
    fill: [
        {
            paint: { kind: "solid", color: "{color.popover}" },
            blend: "normal",
            isVisible: true,
        },
    ],
    backdrop: [],
};

/** Render a panel of the design of some objects, each value shared, else mixed. */
function DesignPanel(properties: {
    /** The objects' designs as they start. */
    readonly objects: readonly JsonObject[];
}): JSX.Element {
    // store what the inputs give to every object, unsetting a reset value
    const locale = useLocale();
    const [objects, setObjects] = createSignal<readonly JsonObject[]>(properties.objects);
    const give = (name: string, value: JsonValue | undefined): void =>
        void setObjects((current) =>
            current.map(({ [name]: _dropped, ...rest }) =>
                value === undefined ? rest : { ...rest, [name]: value },
            ),
        );

    // read the shared value by its schema
    const isAlike = (name: string): boolean =>
        Shared.isAlike(objects().map((object) => object[name]));
    const read = <Value,>(name: string, definition: schema.Schema<Value>) => {
        const value = objects()[0]?.[name];

        return isAlike(name) && value !== undefined ? definition.parse(value) : undefined;
    };

    // render a value's field under its label, its input given
    const field = <Value extends JsonValue>(
        name: string,
        definition: schema.Schema<Value>,
        label: Message,
        layout: ValueLayout,
        input: (properties: InputProperties<Value>) => JSX.Element,
    ): JSX.Element => (
        <ValueField
            label={locale().render(label)}
            layout={layout}
            value={read(name, definition)}
            mixed={!isAlike(name)}
            onValueChange={(value) => give(name, value)}
            onReset={() => give(name, undefined)}
        >
            {input}
        </ValueField>
    );

    // group values under a titled legend
    const group = (title: Message, children: JSX.Element): JSX.Element => (
        <FieldSet>
            <FieldLegend>{locale().render(title)}</FieldLegend>
            {children}
        </FieldSet>
    );

    return (
        <FieldSizeContext value="sm">
            <FieldGroup
                role="group"
                aria-label={locale().render(t.context("title")`Design`)}
                xstyle={styles.panel}
            >
                {field("position", Position, t.context("label")`Position`, "fieldset", (input) => (
                    <PositionInput {...input} />
                ))}
                <FieldSeparator />
                {field(
                    "transform",
                    Transform,
                    t.context("label")`Transforms`,
                    "fieldset",
                    (input) => (
                        <TransformInput {...input} />
                    ),
                )}
                <FieldSeparator />
                {group(
                    t.context("title")`Layout`,
                    <>
                        {field("size", Size, t.context("label")`Size`, "fieldset", (input) => (
                            <SizeInput {...input} />
                        ))}
                        {field(
                            "layout",
                            Layout,
                            t.context("label")`Auto layout`,
                            "fieldset",
                            (input) => (
                                <LayoutInput {...input} />
                            ),
                        )}
                        {field(
                            "overflow",
                            Overflow,
                            t.context("label")`Overflow`,
                            "control",
                            (input) => (
                                <OverflowInput {...input} />
                            ),
                        )}
                    </>,
                )}
                <FieldSeparator />
                {group(
                    t.context("title")`Appearance`,
                    <>
                        {field(
                            "opacity",
                            Opacity,
                            t.context("label")`Opacity`,
                            "fieldset",
                            (input) => (
                                <OpacityInput {...input} />
                            ),
                        )}
                        {field(
                            "corners",
                            Corners,
                            t.context("label")`Corners`,
                            "fieldset",
                            (input) => (
                                <CornersInput {...input} />
                            ),
                        )}
                    </>,
                )}
                <FieldSeparator />
                {group(
                    t.context("title")`Typography`,
                    <>
                        {field(
                            "typography",
                            Typography.bindable,
                            t.context("label")`Type`,
                            "fieldset",
                            (input) => (
                                <TypographyInput {...input} />
                            ),
                        )}
                        {field(
                            "text",
                            TextFormat,
                            t.context("label")`Text`,
                            "fieldset",
                            (input) => (
                                <TextFormatInput {...input} />
                            ),
                        )}
                    </>,
                )}
                <FieldSeparator />
                {field("fill", FillStack, t.context("label")`Fill`, "fieldset", (input) => (
                    <FillStackInput {...input} />
                ))}
                <FieldSeparator />
                {field("stroke", Stroke, t.context("label")`Stroke`, "fieldset", (input) => (
                    <StrokeInput {...input} />
                ))}
                <FieldSeparator />
                {group(
                    t.context("title")`Effects`,
                    <>
                        {field(
                            "shadows",
                            ShadowStack.bindable,
                            t.context("label")`Shadows`,
                            "fieldset",
                            (input) => (
                                <ShadowStackInput {...input} />
                            ),
                        )}
                        {field(
                            "backdrop",
                            FilterStack,
                            t.context("label")`Backdrop`,
                            "fieldset",
                            (input) => (
                                <FilterStackInput {...input} />
                            ),
                        )}
                    </>,
                )}
                <FieldSeparator />
                {field("motion", Motion, t.context("label")`Motion`, "fieldset", (input) => (
                    <MotionField
                        label={input.label}
                        aria-label={input["aria-label"]}
                        disabled={input.disabled}
                        value={input.value}
                        onValueChange={input.onValueChange}
                    />
                ))}
            </FieldGroup>
        </FieldSizeContext>
    );
}
