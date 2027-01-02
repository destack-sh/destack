import { Choice, type ScreenGround, type ScreenWidget } from "@destack/object";
import { t } from "@destack/locale";
import type { JsonValue } from "@destack/schema";
import * as style from "@destack/style";
import { text } from "@destack/theme/text";
import { color, space } from "@destack/theme/tokens.stylex";
import { ChoiceIcon } from "../choice-icon/index.ts";
import { Icon } from "../icon/index.ts";
import { icons } from "../icon/icons.stylex.ts";
import { ToggleGroup, ToggleGroupItem } from "../toggle-group/index.ts";
import { createMemo, For, type JSX, Show, useLocale } from "@destack/view";
import type { Widget } from "@destack/view/declare";

/** The styles of the settings. */
const styles = style.create({
    list: { display: "flex", flexDirection: "column", gap: space[5] },
    section: { display: "flex", flexDirection: "column", gap: space[2], minWidth: 0 },
    // stand as high with a control as without
    heading: {
        display: "flex",
        alignItems: "center",
        justifyContent: "space-between",
        minHeight: space[5],
        color: color.mutedForeground,
    },
    // set two chips of one width beside each other
    chips: { display: "grid", gridTemplateColumns: "repeat(2, minmax(0, 1fr))", gap: space[2] },
    chip: { justifyContent: "flex-start", gap: space[2], minWidth: 0, [icons.size]: space[4] },
    words: { overflow: "hidden", textOverflow: "ellipsis" },
    segments: { width: "100%" },
});

/** Render a section of the settings. */
export function WidgetSection(properties: {
    /** What a person sets. */
    readonly title: string;
    /** The header, then the control. */
    readonly children: JSX.Element;
}): JSX.Element {
    return (
        <section aria-label={properties.title} {...style.attrs(text.sm, styles.section)}>
            {properties.children}
        </section>
    );
}

/** Render the header of a section: the title, and a button at the end. */
export function WidgetSectionHeader(properties: {
    /** The title and the button. */
    readonly children: JSX.Element;
}): JSX.Element {
    return <div {...style.attrs(styles.heading)}>{properties.children}</div>;
}

/** Something a widget shows or leaves out. */
export interface WidgetChip {
    /** The value. */
    readonly value: string;
    /** The title. */
    readonly title: string;
    /** Render the icon before the title. */
    readonly icon: () => JSX.Element;
}

/** Render a chip for each thing a widget shows or leaves out, pressed while shown. */
export function WidgetChips(properties: {
    /** What the chips set. */
    readonly title: string;
    /** The chips. */
    readonly chips: readonly WidgetChip[];
    /** The values of the pressed chips. */
    readonly value: readonly string[];
    /** Handle the person pressing or releasing a chip. */
    readonly onChipChange: (value: string, isShown: boolean) => unknown;
}): JSX.Element {
    return (
        <ToggleGroup
            multiple
            variant="outline"
            aria-label={properties.title}
            value={[...properties.value]}
            onValueChange={(next) => {
                // report the one chip that changed
                const chip = properties.chips.find(
                    ({ value }) => next.includes(value) !== properties.value.includes(value),
                );
                if (chip !== undefined) {
                    properties.onChipChange(chip.value, next.includes(chip.value));
                }
            }}
            xstyle={styles.chips}
        >
            <For each={properties.chips} keyed={({ value }) => value}>
                {(chip) => (
                    <ToggleGroupItem value={chip().value} xstyle={styles.chip}>
                        {chip().icon()}
                        <span {...style.attrs(styles.words)}>{chip().title}</span>
                    </ToggleGroupItem>
                )}
            </For>
        </ToggleGroup>
    );
}

/** A widget on a screen, with the declaration. */
export interface WidgetEntry {
    /** The entry of the screen. */
    readonly entry: ScreenWidget;
    /** The widget. */
    readonly widget: Widget;
}

/** Write a value as the key of a choice. */
function keyOf(value: JsonValue | undefined): string {
    return typeof value === "string" ? value : JSON.stringify(value ?? null);
}

/** Report whether widgets show different values. */
function isMixed(values: readonly unknown[]): boolean {
    return values.some((value) => value !== values[0]);
}

/** The chip of the frame, beside those of the properties. */
const FRAME = "$frame";

/** Render a control for each property that all selected widgets have, and for the frame. */
export function WidgetProperties(properties: {
    /** The selected widgets. */
    readonly entries: readonly WidgetEntry[];
    /** Handle the person setting a property. */
    readonly onValueChange: (name: string, value: JsonValue) => unknown;
    /** Handle the person adding or removing the frame. */
    readonly onGroundChange: (ground: ScreenGround) => unknown;
}): JSX.Element {
    // read the inputs of the first widget that the others have too
    const locale = useLocale();
    const inputs = createMemo(() => {
        const [first, ...others] = properties.entries;

        return Object.entries(first?.widget.properties ?? {})
            .filter(([name]) => others.every(({ widget }) => name in widget.properties))
            .map(([name, field]) => ({ field, input: field.actionInput(name) }))
            .filter(({ input }) => !input.isHidden);
    });
    const options = () => inputs().filter(({ field }) => field.choices !== undefined);
    const switches = () => inputs().filter(({ field }) => field.choices === undefined);

    // read what each widget shows now
    const valuesOf = (name: string, value: JsonValue | undefined) =>
        properties.entries.map(({ entry }) => entry.properties[name] ?? value);

    // offer each part and the frame as a chip
    const chips = () => [
        ...switches().map(({ input }) => ({
            value: input.name,
            title: input.title(locale()),
            icon: () => <Icon icon={input.icon ?? "shapes"} />,
        })),
        {
            value: FRAME,
            title: locale().render(t.context("label")`Frame`),
            icon: () => <Icon icon="square" />,
        },
    ];
    const shown = () => [
        ...switches()
            .filter(({ input }) => valuesOf(input.name, input.default).every(Boolean))
            .map(({ input }) => input.name),
        ...(properties.entries.every(({ entry }) => entry.ground === "card") ? [FRAME] : []),
    ];
    const title = () => locale().render(t.context("title")`Show`);

    return (
        <div {...style.attrs(styles.list)}>
            {/* One of a few */}
            <For each={options()}>
                {({ field, input }) => (
                    <WidgetSection title={input.title(locale())}>
                        <WidgetSectionHeader>{input.title(locale())}</WidgetSectionHeader>
                        <WidgetSegments
                            title={input.title(locale())}
                            choices={(field.choices ?? []).map((each) => Choice.of(each, locale()))}
                            values={valuesOf(input.name, input.default)}
                            onValueChange={(value) => properties.onValueChange(input.name, value)}
                        />
                    </WidgetSection>
                )}
            </For>

            {/* Shown or left out */}
            <WidgetSection title={title()}>
                <WidgetSectionHeader>{title()}</WidgetSectionHeader>
                <WidgetChips
                    title={title()}
                    chips={chips()}
                    value={shown()}
                    onChipChange={(name, isShown) =>
                        name === FRAME
                            ? properties.onGroundChange(isShown ? "card" : "plain")
                            : properties.onValueChange(name, isShown)
                    }
                />
            </WidgetSection>
        </div>
    );
}

/** Render the choices of a property side by side, none chosen where the widgets differ. */
function WidgetSegments(properties: {
    /** What a person chooses. */
    readonly title: string;
    /** The choices. */
    readonly choices: readonly Choice[];
    /** What each widget shows now. */
    readonly values: readonly (JsonValue | undefined)[];
    /** Handle the person choosing. */
    readonly onValueChange: (value: JsonValue) => unknown;
}): JSX.Element {
    return (
        <ToggleGroup
            variant="segmented"
            disallowEmptySelection
            aria-label={properties.title}
            value={isMixed(properties.values) ? "" : keyOf(properties.values[0])}
            onValueChange={(value) => value !== undefined && properties.onValueChange(value)}
            xstyle={styles.segments}
        >
            <For each={properties.choices}>
                {(choice) => (
                    <ToggleGroupItem value={keyOf(choice.value)}>
                        <Show when={choice.icon}>
                            <ChoiceIcon choice={choice} />
                        </Show>
                        {choice.title}
                    </ToggleGroupItem>
                )}
            </For>
        </ToggleGroup>
    );
}
