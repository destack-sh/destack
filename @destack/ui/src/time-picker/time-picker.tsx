import { t } from "@destack/locale";
import { PlainTime, TimeZone } from "@destack/schema";
import * as style from "@destack/style";
import { color, space } from "@destack/theme/tokens.stylex";
import { createMemo, For, type JSX, onSettled, Show, useLocale } from "@destack/view";
import { Button } from "../button/index.ts";
import { bareDateSegmentStyle, dateSegmentBoxStyle } from "../date-segment/index.ts";
import {
    DropdownMenu,
    DropdownMenuContent,
    DropdownMenuItem,
    DropdownMenuTrigger,
} from "../dropdown-menu/index.ts";
import { useFieldSize } from "../field/index.ts";
import { Icon } from "../icon/index.ts";
import { TimeField } from "../time-field/index.ts";

/** The minutes between the times a list offers: half hours, as calendars draw their lines. */
const STEP = 30;

/** The minutes of a day. */
const DAY_MINUTES = 24 * 60;

/** Any day, to write times of day on. */
const DAY = "2024-01-01";

/** The styles of a time picker. */
const styles = style.create({
    picker: {
        gap: 0,
        paddingInlineEnd: 0,
    },
    trigger: {
        marginInlineStart: "auto",
        color: color.mutedForeground,
    },
    // scroll a day of times
    list: {
        maxHeight: "18rem",
    },
    length: {
        marginInlineStart: "auto",
        paddingInlineStart: space[4],
        color: color.mutedForeground,
        fontVariantNumeric: "tabular-nums",
    },
});

/** A time the list of a time picker offers. */
export interface TimePickerChoice {
    /** The time of day. */
    readonly time: PlainTime;
    /** The milliseconds from a start to it, shown beside an end. */
    readonly length?: number;
}

/** The half hours of a day, which a list offers by default. */
const HALF_HOURS: readonly TimePickerChoice[] = Array.from(
    { length: DAY_MINUTES / STEP },
    (_, index) => ({ time: PlainTime.of(index * STEP) }),
);

/** The properties of a time picker. */
export interface TimePickerProperties {
    /** What the time is, for assistive technology, the field's label by default. */
    readonly "aria-label"?: string | undefined;
    /** The id of the element describing the time. */
    readonly "aria-describedby"?: string | undefined;
    /** The time, absent for none. */
    readonly value: PlainTime | undefined;
    /** The times the list offers, the half hours of a day by default. */
    readonly choices?: readonly TimePickerChoice[] | undefined;
    /** Whether it takes no input. */
    readonly disabled?: boolean | undefined;
    /** Whether it must have a time. */
    readonly required?: boolean | undefined;
    /** The StyleX styles applied after the picker's styles. */
    readonly xstyle?: style.Styles;
    /** Handle another time, typed or picked, absent for none. */
    readonly onValueChange: (value: PlainTime | undefined) => void;
}

/** Render a time of day to type, or to pick from a list. */
export function TimePicker(properties: TimePickerProperties): JSX.Element {
    // offer the half hours of a day by default
    const locale = useLocale();
    const fieldSize = useFieldSize();
    const choices = createMemo(() => properties.choices ?? HALF_HOURS);
    const first = createMemo(() => nearest(properties.value, choices()));

    return (
        <div
            data-slot="time-picker"
            {...style.attrs(
                dateSegmentBoxStyle({ disabled: properties.disabled === true, size: fieldSize }),
                styles.picker,
                properties.xstyle,
            )}
        >
            {/* Typed time */}
            <TimeField
                aria-label={properties["aria-label"]}
                aria-describedby={properties["aria-describedby"]}
                required={properties.required}
                disabled={properties.disabled === true}
                value={properties.value}
                onValueChange={(time) => {
                    if (time !== properties.value) {
                        properties.onValueChange(time);
                    }
                }}
                xstyle={bareDateSegmentStyle()}
            />

            {/* List of times */}
            <DropdownMenu>
                <DropdownMenuTrigger
                    render={(attributes) => (
                        <Button
                            {...attributes}
                            variant="ghost"
                            size={fieldSize}
                            isIconOnly
                            disabled={properties.disabled}
                            xstyle={styles.trigger}
                        />
                    )}
                    aria-label={locale().render(t.context("action")`Pick a time`)}
                >
                    <Icon icon="chevron-down" />
                </DropdownMenuTrigger>
                <DropdownMenuContent align="end" xstyle={styles.list}>
                    <For each={choices()}>
                        {(choice) => (
                            <TimePickerItem
                                choice={choice}
                                isNearest={choice === first()}
                                onPick={properties.onValueChange}
                            />
                        )}
                    </For>
                </DropdownMenuContent>
            </DropdownMenu>
        </div>
    );
}

/** Render a time of the list, with its length from a start. */
function TimePickerItem(properties: {
    /** The time. */
    readonly choice: TimePickerChoice;
    /** Whether the list opens on it. */
    readonly isNearest: boolean;
    /** Take the picked time. */
    readonly onPick: (time: PlainTime) => void;
}): JSX.Element {
    // show the nearest time first
    const locale = useLocale();
    let element: HTMLElement | undefined;
    onSettled(() => {
        if (properties.isNearest) {
            element?.scrollIntoView({ block: "center" });
        }
    });

    return (
        <DropdownMenuItem
            ref={(each: HTMLElement) => (element = each)}
            onClick={() => properties.onPick(properties.choice.time)}
        >
            {locale().date(TimeZone.instant("UTC", DAY, properties.choice.time), {
                timeStyle: "short",
                timeZone: "UTC",
            })}
            <Show when={properties.choice.length}>
                {(length) => (
                    <span {...style.attrs(styles.length)}>{locale().duration(length())}</span>
                )}
            </Show>
        </DropdownMenuItem>
    );
}

/** Find the choice the fewest minutes before a time, over midnight too. */
function nearest(
    time: PlainTime | undefined,
    choices: readonly TimePickerChoice[],
): TimePickerChoice | undefined {
    // count the minutes from each choice to the time
    const minutes = time === undefined ? 0 : PlainTime.minutes(time);
    const since = (choice: TimePickerChoice): number =>
        (minutes - PlainTime.minutes(choice.time) + DAY_MINUTES) % DAY_MINUTES;

    return choices.toSorted((left, right) => since(left) - since(right))[0];
}
