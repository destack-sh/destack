import { argument, type Message, plural, t } from "@destack/locale";
import { type PlainDate, type RecurrenceDay, RecurrenceRule, type Weekday } from "@destack/schema";
import * as style from "@destack/style";
import { size } from "@destack/theme/tokens.stylex";
import { createSignal, For, type JSX, Match, Show, Switch, useLocale } from "@destack/view";
import { DatePicker } from "../date-picker/index.ts";
import { useFieldSize } from "../field/index.ts";
import { NumberField } from "../number-field/index.ts";
import { Select, SelectItem } from "../select/index.ts";
import { ToggleGroup, ToggleGroupItem } from "../toggle-group/index.ts";
import { ValueSet, valueStyles } from "./group.tsx";
import type { InputProperties } from "./input.tsx";

/** A week from Monday to Sunday, whose dates name the weekdays in the person's language. */
const WEEK: readonly (readonly [Weekday, PlainDate])[] = [
    [1, "2026-11-30"],
    [2, "2026-12-01"],
    [3, "2026-12-02"],
    [4, "2026-12-03"],
    [5, "2026-12-04"],
    [6, "2026-12-05"],
    [7, "2026-12-06"],
];

/** The period a rule repeats in, counted by its interval, as calendars offer it. */
const FREQUENCIES = {
    daily: t.context("option")`${plural(argument("count"), { one: "day", other: "days" })}`,
    weekly: t.context("option")`${plural(argument("count"), { one: "week", other: "weeks" })}`,
    monthly: t.context("option")`${plural(argument("count"), { one: "month", other: "months" })}`,
    yearly: t.context("option")`${plural(argument("count"), { one: "year", other: "years" })}`,
} satisfies Record<RecurrenceRule["frequency"], Message<"count">>;

/** How a rule ends: never, on a date, or after a number of times. */
const ENDS = {
    never: t.context("option")`Never`,
    until: t.context("option")`On a date`,
    count: t.context("option")`After`,
} as const satisfies Record<string, Message>;

/** The times a rule happens as a person ends it by a number, two weeks of weekdays. */
const COUNT = 10;

/** The rule an input starts at, every week. */
const WEEKLY: RecurrenceRule = { frequency: "weekly" };

/** The styles of a repeating rule's input. */
const styles = style.create({
    every: {
        width: `calc(2 * ${size[4]})`,
    },
    often: {
        flexWrap: "nowrap",
    },
    week: {
        display: "flex",
    },
    day: {
        flex: 1,
    },
    fill: {
        flex: 1,
        minWidth: 0,
    },
});

/** Render the input of a repeating rule: how often, every how many periods, and on which days. */
export function RecurrenceInput(properties: InputProperties<RecurrenceRule>): JSX.Element {
    // read the rule, every week while none is given
    const locale = useLocale();
    const rule = (): RecurrenceRule => properties.value ?? WEEKLY;
    const change = (next: RecurrenceRule): void => properties.onValueChange(next);

    return (
        <ValueSet
            label={properties.label}
            aria-label={properties["aria-label"]}
            xstyle={valueStyles.form}
        >
            {/* Every how many periods */}
            <span {...style.attrs(valueStyles.label)}>
                {locale().render(t.context("label")`Every`)}
            </span>
            <div {...style.attrs(valueStyles.row, styles.often)}>
                <NumberField
                    aria-label={locale().render(t.context("label")`Every`)}
                    xstyle={styles.every}
                    min={1}
                    disabled={properties.disabled}
                    value={rule().interval ?? 1}
                    onValueChange={(interval) => {
                        // leave out an interval of one, the rule's default
                        const { interval: _left, ...rest } = rule();
                        change(
                            interval === undefined || interval === 1 ? rest : { ...rest, interval },
                        );
                    }}
                />
                <Select
                    aria-label={locale().render(t.context("label")`Repeat`)}
                    xstyle={styles.fill}
                    size={useFieldSize()}
                    disabled={properties.disabled}
                    value={rule().frequency}
                    onValueChange={(key) =>
                        // repeat at the new frequency, keeping the interval and dropping the days
                        change({
                            frequency: RecurrenceRule.shape.frequency.parse(key),
                            ...(rule().interval === undefined ? {} : { interval: rule().interval }),
                        })
                    }
                >
                    <For each={Object.entries(FREQUENCIES)}>
                        {([key, title]) => (
                            <SelectItem value={key}>
                                {locale().render(title, { count: rule().interval ?? 1 })}
                            </SelectItem>
                        )}
                    </For>
                </Select>
            </div>

            {/* Weekdays of a weekly rule */}
            <Show when={rule().frequency === "weekly"}>
                <span {...style.attrs(valueStyles.label)}>
                    {locale().render(t.context("label")`On`)}
                </span>
                <RecurrenceDays
                    disabled={properties.disabled}
                    value={rule().byDay}
                    onValueChange={(byDay) => {
                        // repeat on the days pressed, the first date's weekday once none is
                        const { byDay: _left, ...rest } = rule();
                        change(byDay === undefined ? rest : { ...rest, byDay });
                    }}
                />
            </Show>

            {/* When it ends */}
            <span {...style.attrs(valueStyles.label)}>
                {locale().render(t.context("label")`Ends`)}
            </span>
            <RecurrenceEnd disabled={properties.disabled} value={rule()} onValueChange={change} />
        </ValueSet>
    );
}

/** Render when a rule ends: never, on a date picked, or after a number of times. */
function RecurrenceEnd(properties: {
    /** The rule. */
    readonly value: RecurrenceRule;
    /** Whether it takes no input. */
    readonly disabled: boolean | undefined;
    /** Handle the rule ending otherwise. */
    readonly onValueChange: (rule: RecurrenceRule) => void;
}): JSX.Element {
    // read how it ends, by a date still to pick once the person chose one
    const locale = useLocale();
    const [isPicking, setPicking] = createSignal(false);
    const end = (): keyof typeof ENDS => {
        const { until, count } = properties.value;

        return until !== undefined || (isPicking() && count === undefined)
            ? "until"
            : count === undefined
              ? "never"
              : "count";
    };

    // end the rule by one of the two, or by none
    const change = (next: Pick<RecurrenceRule, "until" | "count">): void => {
        const { until: _until, count: _count, ...rest } = properties.value;
        properties.onValueChange({ ...rest, ...next });
    };
    const choose = (key: string | undefined): void => {
        setPicking(key === "until");
        change(key === "count" ? { count: COUNT } : {});
    };

    return (
        <div {...style.attrs(valueStyles.row, styles.often)}>
            <Select
                aria-label={locale().render(t.context("label")`Ends`)}
                xstyle={styles.fill}
                size={useFieldSize()}
                disabled={properties.disabled}
                value={end()}
                onValueChange={choose}
            >
                <For each={Object.entries(ENDS)}>
                    {([key, title]) => (
                        <SelectItem value={key}>{locale().render(title)}</SelectItem>
                    )}
                </For>
            </Select>
            <Switch>
                {/* The last date */}
                <Match when={end() === "until"}>
                    <DatePicker
                        aria-label={locale().render(t.context("label")`Last date`)}
                        disabled={properties.disabled}
                        selected={properties.value.until}
                        onSelect={(until) => change(until === undefined ? {} : { until })}
                    />
                </Match>

                {/* The number of times */}
                <Match when={end() === "count"}>
                    <NumberField
                        aria-label={locale().render(t.context("label")`Times`)}
                        xstyle={styles.every}
                        min={1}
                        disabled={properties.disabled}
                        value={properties.value.count}
                        onValueChange={(count) => change(count === undefined ? {} : { count })}
                    />
                </Match>
            </Switch>
        </div>
    );
}

/** The properties of a rule's weekdays: the days pressed, absent for none. */
interface RecurrenceDaysProperties {
    /** The days pressed. */
    readonly value: readonly RecurrenceDay[] | undefined;
    /** Whether the days take no input. */
    readonly disabled?: boolean | undefined;
    /** Handle the days pressed changing, absent once none is. */
    readonly onValueChange: (value: RecurrenceDay[] | undefined) => void;
}

/** Render the weekdays a rule repeats on, as a strip of their letters. */
export function RecurrenceDays(properties: RecurrenceDaysProperties): JSX.Element {
    const locale = useLocale();

    return (
        <ToggleGroup
            multiple
            variant="segmented"
            xstyle={styles.week}
            aria-label={locale().render(t.context("label")`On`)}
            disabled={properties.disabled}
            value={(properties.value ?? []).map((each) => String(each.day))}
            onValueChange={(keys) => {
                // take the days pressed in week order
                const days = WEEK.filter(([day]) => [keys].flat().includes(String(day)));
                properties.onValueChange(
                    days.length === 0 ? undefined : days.map(([day]) => ({ day })),
                );
            }}
        >
            <For each={WEEK}>
                {([day, date]) => (
                    <ToggleGroupItem
                        value={String(day)}
                        xstyle={styles.day}
                        aria-label={locale().plainDate(date, { weekday: "long" })}
                    >
                        {locale().plainDate(date, { weekday: "narrow" })}
                    </ToggleGroupItem>
                )}
            </For>
        </ToggleGroup>
    );
}
