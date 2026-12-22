import type { ActionInput } from "@destack/object";
import { argument, t } from "@destack/locale";
import { type JsonObject, type JsonValue, present, schema } from "@destack/schema";
import * as style from "@destack/style";
import { media } from "@destack/style/media.stylex";
import { text } from "@destack/theme/text";
import { color, radius, space, stroke, swatch, weight } from "@destack/theme/tokens.stylex";
import {
    type ActionDifference,
    type ActionQuestion,
    createMemo,
    For,
    type JSX,
    Show,
    untrack,
    useActions,
    useAppearance,
    useLocale,
} from "@destack/view";
import { ObjectAvatar } from "../avatar/index.ts";
import { FieldLegend, FieldSet } from "../field/index.ts";
import { Label } from "../label/index.ts";
import { ObjectFieldLabel } from "../object-properties/index.ts";
import { RadioGroup, RadioGroupItem } from "../radio-group/index.ts";
import { ObjectFieldValue } from "../value-field/index.ts";
import { LineText } from "../line-text/index.ts";

/** The fields to take from the picked object, by name. */
const FIELDS = schema.array(schema.string());

/** The two objects of a comparison, the one that stays first. */
const SIDES = ["kept", "other"] as const;

/** The layout of the comparison: a column per object, a row per field. */
const styles = style.create({
    comparison: {
        display: "flex",
        flexDirection: "column",
        gap: space[4],
    },
    // set both objects in equal columns
    columns: {
        display: "grid",
        gridTemplateColumns: "minmax(0, 1fr) minmax(0, 1fr)",
        gap: space[2],
    },
    face: {
        display: "flex",
        alignItems: "center",
        gap: space[2],
        minWidth: 0,
    },
    names: {
        display: "flex",
        flexDirection: "column",
        minWidth: 0,
    },
    name: {
        overflow: "hidden",
        textOverflow: "ellipsis",
        whiteSpace: "nowrap",
        fontWeight: weight.semibold,
    },
    muted: {
        margin: 0,
        color: color.mutedForeground,
    },
    // draw each value as a card, outlined once chosen
    value: {
        display: "flex",
        alignItems: "center",
        gap: space[2],
        minWidth: 0,
        paddingBlock: space[2],
        paddingInline: space[3],
        borderWidth: stroke.border,
        borderColor: color.border,
        borderRadius: radius[3],
        cursor: "pointer",
        backgroundColor: {
            default: "transparent",
            ":hover": { default: null, [media.hover]: color.hover },
        },
    },
    chosen: {
        borderColor: swatch.accentSolid,
        backgroundColor: swatch.accentTint,
    },
});

/** The properties of the choice between two objects' values. */
export interface ActionDifferenceInputProperties {
    /** The question. */
    readonly question: ActionQuestion;
    /** The input taking fields. */
    readonly input: ActionInput;
    /** The values every input has. */
    readonly values: JsonObject;
    /** Take the names of the fields the picked object gives. */
    readonly onValueChange: (value: JsonValue) => void;
}

/** Render two objects side by side, with the values they differ in to choose from. */
export function ActionDifferenceInput(properties: ActionDifferenceInputProperties): JSX.Element {
    // compare the objects, and read which fields the person takes
    const actions = useActions();
    const picked = createMemo(() => {
        const { type } = properties.input;

        return type.kind === "fields" ? properties.values[type.from] : undefined;
    });
    const difference = createMemo(async () => {
        // read them again only once another object is picked
        const { question, input } = properties;
        picked();

        return await actions.difference(
            question.action,
            input,
            question.element,
            untrack(() => properties.values),
        );
    });
    const taken = () => FIELDS.parse(properties.values[properties.input.name] ?? []);
    const take = (name: string, isTaken: boolean): void => {
        const others = taken().filter((each) => each !== name);
        properties.onValueChange(isTaken ? [...others, name] : others);
    };

    return (
        <Show when={difference()}>
            {(found) => (
                <div data-slot="action-difference" {...style.attrs(text.sm, styles.comparison)}>
                    {/* Objects */}
                    <DifferenceObjects difference={found()} />

                    {/* Values of each field */}
                    <For each={found().fields}>
                        {(name) => (
                            <DifferenceField
                                difference={found()}
                                name={name}
                                isTaken={taken().includes(name)}
                                onTakenChange={(isTaken) => take(name, isTaken)}
                            />
                        )}
                    </For>
                </div>
            )}
        </Show>
    );
}

/** Render the two objects by their faces, with what becomes of each and of what they have. */
function DifferenceObjects(properties: {
    /** The two objects. */
    readonly difference: ActionDifference;
}): JSX.Element {
    // title each object as its type presents it
    const locale = useLocale();
    const object = untrack(() => properties.difference.object);
    const appearance = useAppearance(object);
    const title = (side: (typeof SIDES)[number]) => appearance(properties.difference[side]).title;

    return (
        <>
            {/* What moves */}
            <p {...style.attrs(styles.muted)}>
                {locale().render(
                    t`Comments, files and links on ${argument("other")} move to ${argument("kept")}.`,
                    { other: title("other"), kept: title("kept") },
                )}
            </p>

            {/* Faces */}
            <div {...style.attrs(styles.columns)}>
                <For each={SIDES}>
                    {(side) => (
                        <div {...style.attrs(styles.face)}>
                            <ObjectAvatar
                                reference={object.reference(
                                    properties.difference[side].scope,
                                    properties.difference[side].id,
                                )}
                                size="lg"
                            />
                            <div {...style.attrs(styles.names)}>
                                <span {...style.attrs(styles.name)}>
                                    <LineText text={title(side)} />
                                </span>
                                <span {...style.attrs(text.xs, styles.muted)}>
                                    {locale().render(
                                        side === "kept"
                                            ? t.context("label")`Stays`
                                            : t.context("label")`Moves to the trash`,
                                    )}
                                </span>
                            </div>
                        </div>
                    )}
                </For>
            </div>
        </>
    );
}

/** Render a field with both values as cards, the chosen one outlined. */
function DifferenceField(properties: {
    /** The two objects. */
    readonly difference: ActionDifference;
    /** The field. */
    readonly name: string;
    /** Whether the picked object's value is chosen. */
    readonly isTaken: boolean;
    /** Choose a side. */
    readonly onTakenChange: (isTaken: boolean) => void;
}): JSX.Element {
    // name the field, and read which value is chosen
    const locale = useLocale();
    const label = () =>
        present(
            properties.difference.object.label(properties.name),
            `the label of field '${properties.name}'`,
        );
    const chosen = () => (properties.isTaken ? "other" : "kept");

    return (
        <FieldSet>
            <FieldLegend variant="label">
                <ObjectFieldLabel object={properties.difference.object} name={properties.name} />
            </FieldLegend>
            <RadioGroup
                aria-label={locale().render(label())}
                value={chosen()}
                onValueChange={(value) => properties.onTakenChange(value === "other")}
                xstyle={styles.columns}
            >
                <For each={SIDES}>
                    {(side) => (
                        <Label xstyle={[styles.value, chosen() === side && styles.chosen]}>
                            <RadioGroupItem value={side} />
                            <ObjectFieldValue
                                object={properties.difference.object}
                                row={properties.difference[side]}
                                name={properties.name}
                                properties={{}}
                            />
                        </Label>
                    )}
                </For>
            </RadioGroup>
        </FieldSet>
    );
}
