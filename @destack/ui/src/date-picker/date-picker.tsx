import { Icon } from "@destack/ui/icon";
import { type Localization, plural, t } from "@destack/locale";
import { PlainDate } from "@destack/schema";
import * as style from "@destack/style";
import { color, size, space, weight } from "@destack/theme/tokens.stylex";
import {
    createControllableSignal,
    createUniqueId,
    For,
    type JSX,
    Show,
    untrack,
    useLocale,
    usePageWindow,
} from "@destack/view";
import { Button, type ButtonVariant } from "../button/index.ts";
import {
    Calendar,
    isDays,
    isRange,
    type CalendarMultiple,
    type CalendarRange,
    type CalendarSelection,
    type CalendarSingle,
    type CalendarValue,
    type DateRange,
} from "../calendar/index.ts";
import { DateField } from "../date-field/index.ts";
import { useFieldSize } from "../field/index.ts";
import { FieldContext, useFieldState } from "../field/state.ts";
import type { OpenProperties } from "../layer/index.ts";
import { Popover, PopoverContent, PopoverTrigger, usePopover } from "../popover/index.ts";
import { bareDateSegmentStyle, dateSegmentBoxStyle } from "../date-segment/index.ts";

/** The styles of a date picker's fields, trigger and panel. */
const styles = style.create({
    group: {
        gap: space[1],
        paddingInlineEnd: space[1],
    },
    separator: {
        color: color.mutedForeground,
    },
    button: {
        marginInlineStart: "auto",
    },
    trigger: {
        justifyContent: "flex-start",
        minWidth: `calc(6 * ${size[3]})`,
        fontWeight: weight.regular,
    },
    placeholder: {
        color: color.mutedForeground,
    },
    content: {
        width: "auto",
    },
    // the presets beside the calendar, above it in a compact window
    picker: {
        display: "flex",
        gap: space[4],
    },
    pickerSheet: {
        flexDirection: "column",
        gap: space[3],
    },
    presets: {
        display: "flex",
        flexDirection: "column",
        gap: space[1],
        // start the words on the edge the content starts on
        marginInlineStart: `calc(-1 * ${space.controlBase})`,
    },
    presetsSheet: {
        flexDirection: "row",
        flexWrap: "wrap",
        gap: space[2],
        marginInlineStart: 0,
    },
    preset: {
        justifyContent: "flex-start",
    },
    calendarSheet: {
        display: "flex",
    },
    presetSheet: {
        flexGrow: 1,
        justifyContent: "center",
    },
});

/** The properties of a date picker: its look and the selection of its mode. */
export type DatePickerProperties = {
    /** The text a multiple date picker's trigger shows before a day is chosen. */
    readonly placeholder?: string;
    /** Report whether a day cannot be chosen, beside the limits. */
    readonly isDateUnavailable?: (day: PlainDate) => boolean;
    /** The look of a multiple date picker's trigger, outline by default. */
    readonly variant?: ButtonVariant;
    /** The name of the picker, such as the field it fills. */
    readonly "aria-label"?: string | undefined;
    /** Whether it takes no input, as its field does when absent. */
    readonly disabled?: boolean | undefined;
    /** Whether it needs a day, as its field does when absent. */
    readonly required?: boolean | undefined;
    /** The choices offered beside the calendar, such as today or the next seven days. */
    readonly presets?: readonly DatePickerPreset[];
    /** The day the calendar counts as today, the page clock's by default. */
    readonly today?: PlainDate;
    /** Whether the calendar is open, which makes the open state controlled. */
    readonly open?: boolean | undefined;
    /** Whether the calendar starts open while the open state is uncontrolled. */
    readonly defaultOpen?: boolean | undefined;
    /** Handle the calendar opening or closing. */
    readonly onOpenChange?: OpenProperties["onOpenChange"];
} & DatePickerSelection;

/** A choice a date picker offers beside its calendar. */
export interface DatePickerPreset {
    /** The choice's name, such as "Next 7 days". */
    readonly label: string;
    /** The days it chooses, in the picker's mode. */
    readonly value: CalendarValue;
}

/** A date picker typing or picking one day. */
export interface DatePickerSingle extends Omit<CalendarSingle, "onSelect"> {
    /** Handle the day changing, undefined once the typed day is missing or impossible. */
    readonly onSelect?: (selected: PlainDate | undefined) => void;
}

/** A date picker typing or picking a range, its start first. */
export interface DatePickerRange extends Omit<CalendarRange, "onSelect"> {
    /** Handle the range changing, undefined once the typed start is missing or impossible. */
    readonly onSelect?: (selected: DateRange | undefined) => void;
}

/** The selection of a date picker in any mode. */
export type DatePickerSelection = DatePickerSingle | DatePickerRange | CalendarMultiple;

/** Render a date picker: fields that type a day or a range beside a button opening a calendar. */
export function DatePicker(properties: DatePickerProperties): JSX.Element {
    return (
        <Popover
            open={properties.open}
            defaultOpen={properties.defaultOpen}
            onOpenChange={properties.onOpenChange}
        >
            <DatePickerPanel {...properties} />
        </Popover>
    );
}

/** Render the fields or the trigger and the calendar of a date picker inside its popover. */
function DatePickerPanel(properties: DatePickerProperties): JSX.Element {
    // read the popover and the chosen days
    const popover = usePopover();
    const pageWindow = usePageWindow();
    const isCompact = () => pageWindow.size() === "compact";
    const [value, setValue] = createControllableSignal<CalendarValue>({
        isControlled: () => "selected" in properties,
        value: () => properties.selected,
        defaultValue: untrack(() => properties.defaultSelected),
        onChange: (next) => report(properties, next),
    });

    // store and report a choice, closing the popover once it is complete
    const change = (next: CalendarValue, isComplete: boolean) => {
        setValue(next);
        if (isComplete) {
            popover.close();
        }
    };

    return (
        <>
            <Show
                when={properties.mode === "multiple"}
                fallback={
                    <DatePickerFields
                        properties={properties}
                        value={value()}
                        onValueChange={(next) => change(next, false)}
                    />
                }
            >
                <DatePickerTrigger properties={properties} value={value()} />
            </Show>
            <PopoverContent align="start" data-slot="date-picker-content" xstyle={styles.content}>
                <div {...style.attrs(styles.picker, isCompact() && styles.pickerSheet)}>
                    {/* Presets */}
                    <Show when={properties.presets}>
                        {(presets) => (
                            <div
                                role="group"
                                data-slot="date-picker-presets"
                                {...style.attrs(styles.presets, isCompact() && styles.presetsSheet)}
                            >
                                <For each={presets()}>
                                    {(preset) => (
                                        <Button
                                            variant={isCompact() ? "secondary" : "ghost"}
                                            xstyle={[
                                                styles.preset,
                                                isCompact() && styles.presetSheet,
                                            ]}
                                            onClick={() => change(preset.value, true)}
                                        >
                                            {preset.label}
                                        </Button>
                                    )}
                                </For>
                            </div>
                        )}
                    </Show>

                    {/* Calendar */}
                    <Show when={popover.isOpen()}>
                        <Calendar
                            autoFocus
                            xstyle={isCompact() && styles.calendarSheet}
                            {...selectionOf(properties.mode, value(), change)}
                            {...(properties.today === undefined ? {} : { today: properties.today })}
                            isDateUnavailable={properties.isDateUnavailable ?? (() => false)}
                        />
                    </Show>
                </div>
            </PopoverContent>
        </>
    );
}

/** Render a group of the fields that type a day, or a range's start and end. */
function DatePickerFields(properties: {
    /** The date picker's properties. */
    readonly properties: DatePickerProperties;
    /** The chosen day or range. */
    readonly value: CalendarValue;
    /** Handle a typed day or range. */
    readonly onValueChange: (value: CalendarValue) => void;
}): JSX.Element {
    // label the group by its field's label, else by the picker's name
    const locale = useLocale();
    const field = useFieldState();
    const picker = properties.properties;
    const isDisabled = (): boolean => picker.disabled === true || field?.isDisabled() === true;
    const range = (): DateRange | undefined =>
        isRange(properties.value) ? properties.value : undefined;
    field?.group();

    // store the end typed last, which the range takes once a start before it is typed
    let end: PlainDate | undefined;

    // read the size of the fields around
    const fieldSize = useFieldSize();

    return (
        <div
            role="group"
            data-slot="date-picker"
            aria-label={picker["aria-label"]}
            {...field?.groupAttributes()}
            {...style.attrs(
                dateSegmentBoxStyle({
                    invalid: field?.isInvalid() === true,
                    disabled: isDisabled(),
                    size: fieldSize,
                }),
                styles.group,
            )}
        >
            {/* Typed day, or typed start and end */}
            <FieldContext value={null}>
                <Show
                    when={picker.mode === "range"}
                    fallback={
                        <DateField
                            value={singleOf(properties.value)}
                            onValueChange={(day) => properties.onValueChange(day)}
                            required={picker.required}
                            disabled={isDisabled()}
                            xstyle={bareDateSegmentStyle()}
                        />
                    }
                >
                    <DateField
                        aria-label={locale().render(t.context("label")`Start date`)}
                        value={range()?.from}
                        onValueChange={(from) =>
                            properties.onValueChange(rangeOf(from, range()?.to ?? end))
                        }
                        disabled={isDisabled()}
                        xstyle={bareDateSegmentStyle()}
                    />
                    <span aria-hidden="true" {...style.attrs(styles.separator)}>
                        –
                    </span>
                    <DateField
                        aria-label={locale().render(t.context("label")`End date`)}
                        value={range()?.to}
                        onValueChange={(to) => {
                            // store the typed end, reporting it once the range has a start
                            const from = range()?.from;
                            end = to;
                            if (from !== undefined) {
                                properties.onValueChange(rangeOf(from, to));
                            }
                        }}
                        disabled={isDisabled()}
                        xstyle={bareDateSegmentStyle()}
                    />
                </Show>
            </FieldContext>

            {/* Calendar button */}
            <PopoverTrigger
                render={(attributes) => (
                    <Button
                        isIconOnly
                        {...attributes}
                        variant="ghost"
                        size="sm"
                        disabled={isDisabled()}
                        xstyle={styles.button}
                    />
                )}
                aria-label={locale().render(t`Pick a date`)}
                data-slot="date-picker-trigger"
            >
                <Icon icon="calendar" />
            </PopoverTrigger>
        </div>
    );
}

/** Render the button of a multiple date picker that shows the chosen days. */
function DatePickerTrigger(properties: {
    readonly properties: DatePickerProperties;
    readonly value: CalendarValue;
}): JSX.Element {
    // read the locale and the ids naming the button
    const locale = useLocale();
    const field = useFieldState();
    const picker = properties.properties;
    const labelId = createUniqueId();
    const valueId = createUniqueId();

    return (
        <PopoverTrigger
            render={(attributes) => (
                <Button
                    {...attributes}
                    variant={picker.variant ?? "outline"}
                    disabled={picker.disabled === true || field?.isDisabled() === true}
                    xstyle={[styles.trigger, properties.value === undefined && styles.placeholder]}
                />
            )}
            aria-labelledby={
                picker["aria-label"] === undefined ? undefined : `${labelId} ${valueId}`
            }
            aria-haspopup="dialog"
            data-slot="date-picker-trigger"
        >
            {/* Name and chosen days */}
            <Icon icon="calendar" />
            <Show when={picker["aria-label"]}>
                {(label) => (
                    <span id={labelId} hidden>
                        {label()}
                    </span>
                )}
            </Show>
            <span id={valueId}>
                {labelOf(
                    isDays(properties.value) ? properties.value : [],
                    locale(),
                    picker.placeholder ?? locale().render(t`Pick a date`),
                    (count) =>
                        locale().render(t`${plural(count, { one: "# date", other: "# dates" })}`),
                )}
            </span>
        </PopoverTrigger>
    );
}

/** Build the calendar selection of a mode, closing on a single day or a complete range. */
function selectionOf(
    mode: DatePickerSelection["mode"],
    value: CalendarValue,
    change: (next: CalendarValue, isComplete: boolean) => void,
): CalendarSelection {
    if (mode === "multiple") {
        return {
            mode,
            selected: isDays(value) ? value : [],
            onSelect: (days) => change(days, false),
        };
    } else if (mode === "range") {
        return {
            mode,
            selected: isRange(value) ? value : undefined,
            onSelect: (range) => change(range, range.to !== undefined),
        };
    } else {
        return {
            mode: "single",
            selected: singleOf(value),
            onSelect: (day) => change(day, true),
        };
    }
}

/** Write the chosen days like the locale's medium dates, one as its date and several as a count. */
function labelOf(
    days: readonly PlainDate[],
    locale: Localization,
    placeholder: string,
    count: (days: number) => string,
): string {
    // prompt before a day is chosen
    const [first] = days;
    if (first === undefined) {
        return placeholder;
    }

    return days.length === 1
        ? locale.plainDate(first, { dateStyle: "medium" })
        : count(days.length);
}

/** Build the range from a start to an end. */
function rangeOf(from: PlainDate | undefined, to: PlainDate | undefined): DateRange | undefined {
    // leave the range out without a start
    if (from === undefined) {
        return undefined;
    }

    return to !== undefined && PlainDate.compare(to, from) >= 0 ? { from, to } : { from };
}

/** Read the one day of a single date picker's value, undefined for none. */
function singleOf(value: CalendarValue): PlainDate | undefined {
    return value === undefined || isDays(value) || isRange(value) ? undefined : value;
}

/** Tell a date picker's change handler its new value, typed for its mode. */
function report(selection: DatePickerSelection, value: CalendarValue): void {
    // the chosen days
    if (selection.mode === "multiple") {
        selection.onSelect?.(isDays(value) ? value : []);
    }
    // the range, none without a start
    else if (selection.mode === "range") {
        selection.onSelect?.(isRange(value) ? value : undefined);
    }
    // the day, none once cleared
    else {
        selection.onSelect?.(singleOf(value));
    }
}
