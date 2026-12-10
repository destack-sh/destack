import { Toggle } from "../toggle/index.ts";
import arrowDownLeftIcon from "@destack/icon/core/arrow-down-left";
import arrowDownRightIcon from "@destack/icon/core/arrow-down-right";
import arrowDownToLineIcon from "@destack/icon/core/arrow-down-to-line";
import arrowLeftToLineIcon from "@destack/icon/core/arrow-left-to-line";
import arrowRightToLineIcon from "@destack/icon/core/arrow-right-to-line";
import arrowUpToLineIcon from "@destack/icon/core/arrow-up-to-line";
import arrowUpLeftIcon from "@destack/icon/core/arrow-up-left";
import arrowUpRightIcon from "@destack/icon/core/arrow-up-right";
import squareDashedIcon from "@destack/icon/core/square-dashed";
import maximizeIcon from "@destack/icon/core/maximize";
import scanIcon from "@destack/icon/core/scan";
import squareIcon from "@destack/icon/core/square";
import { type Message, t } from "@destack/locale";
import { present } from "@destack/schema";
import { type Bindable, BoxSides, Corners, Dimension } from "@destack/style";
import { createSignal, For, type JSX, Show, untrack, useLocale } from "@destack/view";
import type { IconDrawing } from "@destack/icon";
import { FieldGroup } from "../field/field.tsx";
import { Icon } from "../icon/index.ts";
import { ValueSet, ValueSetActions } from "./group.tsx";
import type { InputProperties } from "./input.tsx";
import { DimensionInput } from "./dimension.tsx";
import { NumberFieldInput, NumberFieldPrefix } from "../number-field/index.ts";

/** Render the input of a box's corners: one radius for all, or one for each corner. */
export function CornersInput(properties: InputProperties<Corners>): JSX.Element {
    // read the corners, square ones where none are given
    const corners = (): Corners => properties.value ?? Corners.initial;
    const labels = {
        topLeft: t.context("label")`Top left`,
        topRight: t.context("label")`Top right`,
        bottomRight: t.context("label")`Bottom right`,
        bottomLeft: t.context("label")`Bottom left`,
    } satisfies Record<keyof Corners, Message>;

    return (
        <SidesInput
            label={properties.label}
            aria-label={properties["aria-label"]}
            keys={["topLeft", "topRight", "bottomRight", "bottomLeft"]}
            labels={labels}
            each={t.context("action")`Each corner`}
            every={t.context("label")`All corners`}
            everyIcon={maximizeIcon}
            eachIcon={scanIcon}
            icons={{
                topLeft: arrowUpLeftIcon,
                topRight: arrowUpRightIcon,
                bottomRight: arrowDownRightIcon,
                bottomLeft: arrowDownLeftIcon,
            }}
            value={corners()}
            disabled={properties.disabled === true}
            all={(length) => Corners.all(length)}
            onValueChange={(next) => properties.onValueChange(next)}
        />
    );
}

/** Render the input of a box's sides: one length for all, or one for each side. */
export function BoxSidesInput(properties: InputProperties<BoxSides>): JSX.Element {
    // read the sides, none where none are given
    const sides = (): BoxSides => properties.value ?? BoxSides.initial;
    const labels = {
        top: t.context("label")`Top`,
        right: t.context("label")`Right`,
        bottom: t.context("label")`Bottom`,
        left: t.context("label")`Left`,
    } satisfies Record<keyof BoxSides, Message>;

    return (
        <SidesInput
            label={properties.label}
            aria-label={properties["aria-label"]}
            keys={["top", "right", "bottom", "left"]}
            labels={labels}
            each={t.context("action")`Each side`}
            every={t.context("label")`All sides`}
            everyIcon={squareIcon}
            eachIcon={squareDashedIcon}
            icons={{
                top: arrowUpToLineIcon,
                right: arrowRightToLineIcon,
                bottom: arrowDownToLineIcon,
                left: arrowLeftToLineIcon,
            }}
            value={sides()}
            disabled={properties.disabled === true}
            all={(length) => BoxSides.all(length)}
            onValueChange={(next) => properties.onValueChange(next)}
        />
    );
}

/** Render four lengths of a box: one for all while they match, else one for each. */
function SidesInput<Key extends string>(properties: {
    /** What the four are called, shown as their legend. */
    readonly label: string | undefined;
    /** What the four are called where no legend shows. */
    readonly "aria-label": string | undefined;
    /** The four, in the order CSS writes them. */
    readonly keys: readonly Key[];
    /** What each of the four is called. */
    readonly labels: Readonly<Record<Key, Message>>;
    /** What the toggle to set each one apart is called. */
    readonly each: Message;
    /** What the one length of all four is called. */
    readonly every: Message;
    /** The icon of the one length of all four. */
    readonly everyIcon: IconDrawing;
    /** The icon of the toggle to set each one apart. */
    readonly eachIcon: IconDrawing;
    /** The icon of each of the four. */
    readonly icons: Readonly<Record<Key, IconDrawing>>;
    /** The four lengths. */
    readonly value: Readonly<Record<Key, Bindable<Dimension>>>;
    /** Whether it takes no input. */
    readonly disabled: boolean;
    /** Give all four one length. */
    readonly all: (length: Bindable<Dimension>) => Readonly<Record<Key, Bindable<Dimension>>>;
    /** Handle the lengths changing. */
    readonly onValueChange: (value: Readonly<Record<Key, Bindable<Dimension>>>) => void;
}): JSX.Element {
    // show one length while all match, and each apart once they differ or a person asks
    const locale = useLocale();
    const lengths = () => properties.keys.map((key) => properties.value[key]);
    const distinct = untrack(() => new Set(lengths().map((length) => Dimension.css(length))));
    const [isEach, setEach] = createSignal(distinct.size > 1);

    return (
        <ValueSet label={properties.label} aria-label={properties["aria-label"]}>
            <ValueSetActions>
                <Toggle
                    size="sm"
                    isIconOnly
                    aria-label={locale.render(properties.each)}
                    disabled={properties.disabled}
                    pressed={isEach()}
                    onPressedChange={setEach}
                >
                    <Icon icon={properties.eachIcon} />
                </Toggle>
            </ValueSetActions>
            {/* One length for all four, or each one's own */}
            <Show
                when={isEach()}
                fallback={
                    <FieldGroup columns={1}>
                        <DimensionInput
                            aria-label={locale.render(properties.every)}
                            disabled={properties.disabled}
                            value={present(lengths()[0], "the first length")}
                            onValueChange={(length) =>
                                properties.onValueChange(properties.all(length))
                            }
                        >
                            <NumberFieldPrefix>
                                <Icon icon={properties.everyIcon} />
                            </NumberFieldPrefix>
                            <NumberFieldInput />
                        </DimensionInput>
                    </FieldGroup>
                }
            >
                <FieldGroup columns={2}>
                    <For each={properties.keys}>
                        {(key) => (
                            <DimensionInput
                                aria-label={locale.render(properties.labels[key])}
                                disabled={properties.disabled}
                                value={properties.value[key]}
                                onValueChange={(length) =>
                                    properties.onValueChange({
                                        ...properties.value,
                                        [key]: length,
                                    })
                                }
                            >
                                <NumberFieldPrefix>
                                    <Icon icon={properties.icons[key]} />
                                </NumberFieldPrefix>
                                <NumberFieldInput />
                            </DimensionInput>
                        )}
                    </For>
                </FieldGroup>
            </Show>
        </ValueSet>
    );
}
