import { argument, type Message, plural, t } from "@destack/locale";
import { ValueType } from "@destack/object";
import {
    PlainDate,
    type PlainTime,
    type RecurrenceDay,
    type RecurrenceRule,
    Timing,
    schema,
    TimeZone,
} from "@destack/schema";
import * as style from "@destack/style";
import { text } from "@destack/theme/text";
import { color, radius, size, space, stroke, weight } from "@destack/theme/tokens.stylex";
import {
    createMemo,
    For,
    type JSX,
    onSettled,
    Show,
    useEnvironment,
    useLocale,
} from "@destack/view";
import { DateField } from "../date-field/index.ts";
import { NumberField } from "../number-field/index.ts";
import { Select, SelectItem } from "../select/index.ts";
import { TimeField } from "../time-field/index.ts";
import { ValueSet, valueStyles } from "./group.tsx";
import { RecurrenceDays } from "./recurrence.tsx";
import type { ValueInputProperties } from "./value-field.tsx";

/** The time of day a new timing falls at, the start of a working day. */
const START_AT: PlainTime = "09:00";

/** The repeats a rule ending after some starts with, as calendars offer. */
const ENDING_COUNT = 10;

/** The months a rule ending on a date runs for at first, a quarter. */
const ENDING_MONTHS = 3;

/** The next occurrences the input lists, two rows of four. */
const NEXT_COUNT = 8;

/** The first time of day, where a day's repeats start at first. */
const MIDNIGHT: PlainTime = "00:00";

/** The last time of day, where a day's repeats end by default. */
const LAST_MINUTE: PlainTime = "23:59";

/** Every day of a week, where a day's repeats fall at first. */
const EVERY_DAY: RecurrenceDay[] = [1, 2, 3, 4, 5, 6, 7].map((day) => ({ day }));

/** How often a timing repeats: within a day, or by its rule's period. */
const UNIT = schema.enum(["minutely", "hourly", "daily", "weekly", "monthly", "yearly"]);

/** How often a timing repeats. */
type Unit = schema.Infer<typeof UNIT>;

/** The units a timing repeats every so many of, counted by how many. */
const UNITS = {
    minutely: t.context(
        "option",
    )`${plural(argument("count"), { one: "minute", other: "minutes" })}`,
    hourly: t.context("option")`${plural(argument("count"), { one: "hour", other: "hours" })}`,
    daily: t.context("option")`${plural(argument("count"), { one: "day", other: "days" })}`,
    weekly: t.context("option")`${plural(argument("count"), { one: "week", other: "weeks" })}`,
    monthly: t.context("option")`${plural(argument("count"), { one: "month", other: "months" })}`,
    yearly: t.context("option")`${plural(argument("count"), { one: "year", other: "years" })}`,
} satisfies Record<Unit, Message<"count">>;

/** A timing people pick: a rule at a time of day. */
type CalendarTiming = Extract<Timing, { readonly timing: "calendar" }>;

/** How a rule ends: never, after some repeats, or on a date. */
type Ending = "never" | "count" | "until";

/** How a rule ends, as calendars offer it. */
const ENDINGS = {
    never: t.context("option")`Never`,
    count: t.context("option")`After`,
    until: t.context("option")`On a date`,
} satisfies Record<Ending, ReturnType<typeof t>>;

/** The styles of a timing's input. */
const styles = style.create({
    count: {
        width: `calc(2 * ${size[4]})`,
    },
    ends: {
        flexWrap: "nowrap",
    },
    // line the month's days up with the fields, outside its own padding
    next: {
        display: "grid",
        gridTemplateColumns: "repeat(4, minmax(0, 1fr))",
        gap: space[2],
        marginBlockStart: space[2],
        marginBlockEnd: 0,
        marginInline: 0,
        padding: 0,
        listStyle: "none",
    },
    occurrence: {
        display: "flex",
        flexDirection: "column",
        paddingBlock: space[2],
        paddingInline: space[3],
        borderWidth: stroke.border,
        borderStyle: "solid",
        borderColor: color.border,
        borderRadius: radius[3],
        fontVariantNumeric: "tabular-nums",
    },
    day: {
        fontWeight: weight.medium,
    },
    often: {
        flexWrap: "nowrap",
    },
    hours: {
        display: "grid",
        gridTemplateColumns: "minmax(0, 1fr)",
        alignItems: "center",
        gap: space[2],
    },
    span: {
        gridTemplateColumns: "minmax(0, 1fr) auto minmax(0, 1fr)",
    },
    fill: {
        flex: 1,
        minWidth: 0,
    },
});

/** Render a timing as one sentence of how often, when and until, over a calendar of its dates. */
export function TimingInput(properties: ValueInputProperties): JSX.Element {
    // read the timing, every week from today at nine while none is given
    const locale = useLocale();
    const environment = useEnvironment();
    const given = (): Timing | undefined => Timing.safeParse(properties.value).data;
    const calendar = (): CalendarTiming => {
        // take a given calendar timing
        const timing = given();
        if (timing?.timing === "calendar") {
            return timing;
        }

        // start weekly from today in the reader's zone
        const zone = locale().timeZone;
        const startsOn = TimeZone.date(zone, environment.clock.now());

        return {
            timing: "calendar",
            rule: { frequency: "weekly", byDay: [{ day: PlainDate.dayOfWeek(startsOn) }] },
            startsOn,
            at: START_AT,
            timezone: zone,
        };
    };
    const change = (next: Partial<CalendarTiming>): void =>
        properties.onValueChange({ ...calendar(), ...next });

    // give the shown timing at once, as a picker gives its shown default
    onSettled(() => {
        if (given() === undefined && properties.disabled !== true) {
            change({});
        }
    });

    // split the rule into how often it repeats and how it ends
    const often = (): RecurrenceRule => {
        const { count: _count, until: _until, ...rest } = calendar().rule;

        return rest;
    };
    const ending = (): Ending => {
        const { rule } = calendar();

        return rule.count !== undefined ? "count" : rule.until !== undefined ? "until" : "never";
    };
    const end = (next: Pick<RecurrenceRule, "count" | "until">): void =>
        change({ rule: { ...often(), ...next } });

    // read how often: a gap within a day, else the rule's period
    const unit = (): Unit => {
        const { every, rule } = calendar();

        return every === undefined ? rule.frequency : every % 60 === 0 ? "hourly" : "minutely";
    };
    const count = (): number => {
        const { every, rule } = calendar();

        return every === undefined ? (rule.interval ?? 1) : every / (unit() === "hourly" ? 60 : 1);
    };
    const isWithinDay = (): boolean => calendar().every !== undefined;

    // read the days it falls on: the picked, else the first date's weekday
    const days = (): RecurrenceDay[] =>
        calendar().rule.byDay ?? [{ day: PlainDate.dayOfWeek(calendar().startsOn) }];

    // repeat every some units, on every day within a day, else on its weekday each week
    const repeat = (next: Unit, times: number): void => {
        // take how the rule ends
        const { count: ends, until } = calendar().rule;
        const kept = {
            ...(ends === undefined ? {} : { count: ends }),
            ...(until === undefined ? {} : { until }),
        };

        // repeat within a day on its days, from midnight when it repeated by day
        const { every: _every, lastAt: _lastAt, ...daily } = calendar();
        if (next === "minutely" || next === "hourly") {
            const every = next === "hourly" ? times * 60 : times;
            const byDay = isWithinDay() ? days() : EVERY_DAY;
            const hours = isWithinDay() ? {} : { at: MIDNIGHT };
            properties.onValueChange({
                ...calendar(),
                ...hours,
                every,
                rule: { frequency: "weekly", byDay, ...kept },
            });
        }
        // repeat by day or longer, at nine when it repeated within a day
        else {
            const interval = times === 1 ? {} : { interval: times };
            const byDay = next === "weekly" ? { byDay: days() } : {};
            const at = isWithinDay() ? { at: START_AT } : {};
            properties.onValueChange({
                ...daily,
                ...at,
                rule: { frequency: next, ...interval, ...byDay, ...kept },
            });
        }
    };

    // list the next occurrences from now, fewer once the timing ends
    const next = createMemo(() => Timing.next(calendar(), environment.clock.now(), NEXT_COUNT));

    // write a day as today or tomorrow, else as its weekday and date
    const dayOf = (at: number): string => {
        // count the days from today in the reader's zone
        const zone = locale().timeZone;
        const day = TimeZone.date(zone, at);
        const today = TimeZone.date(zone, environment.clock.now());
        const ahead = PlainDate.daysUntil(today, day);

        return ahead <= 1
            ? locale().capitalize(locale().relativeDay(day, today))
            : locale().date(at, { weekday: "short", month: "short", day: "numeric" });
    };

    return (
        <Show
            when={given() === undefined || given()?.timing === "calendar"}
            fallback={
                <span>{ValueType.plain(properties.type, properties.value ?? null, locale())}</span>
            }
        >
            <ValueSet aria-label={properties["aria-label"]} xstyle={[text.sm, valueStyles.group]}>
                {/* How often, and on which days */}
                <div {...style.attrs(valueStyles.form)}>
                    <span {...style.attrs(valueStyles.label)}>
                        {locale().render(t.context("label")`Every`)}
                    </span>
                    <div {...style.attrs(valueStyles.row, styles.often)}>
                        <NumberField
                            aria-label={locale().render(t.context("label")`Every`)}
                            xstyle={styles.count}
                            min={1}
                            disabled={properties.disabled}
                            value={count()}
                            onValueChange={(times) => repeat(unit(), times ?? 1)}
                        />
                        <Select
                            aria-label={locale().render(t.context("label")`Unit`)}
                            xstyle={styles.fill}
                            disabled={properties.disabled}
                            value={unit()}
                            onValueChange={(key) => repeat(UNIT.parse(key), count())}
                        >
                            <For each={Object.entries(UNITS)}>
                                {([key, title]) => (
                                    <SelectItem value={key}>
                                        {locale().render(title, { count: count() })}
                                    </SelectItem>
                                )}
                            </For>
                        </Select>
                    </div>
                    <Show when={unit() === "weekly" || isWithinDay()}>
                        <span {...style.attrs(valueStyles.label)}>
                            {locale().render(t.context("label")`On`)}
                        </span>
                        <RecurrenceDays
                            disabled={properties.disabled}
                            value={days()}
                            onValueChange={(byDay) => {
                                // repeat on the days pressed, the first date's weekday once none is
                                const { byDay: _left, ...rest } = calendar().rule;
                                change({ rule: byDay === undefined ? rest : { ...rest, byDay } });
                            }}
                        />
                    </Show>
                </div>

                {/* At what time, then until when */}
                <div {...style.attrs(valueStyles.form)}>
                    <span {...style.attrs(valueStyles.label)}>
                        {isWithinDay()
                            ? locale().render(t.context("label")`From`)
                            : locale().render(t.context("label")`At`)}
                    </span>
                    <div {...style.attrs(styles.hours, isWithinDay() && styles.span)}>
                        <TimeField
                            aria-label={locale().render(t.context("label")`At`)}
                            disabled={properties.disabled === true}
                            value={calendar().at}
                            onValueChange={(at) => {
                                // keep the time until a whole one is given
                                if (at !== undefined) {
                                    change({ at });
                                }
                            }}
                        />
                        <Show when={isWithinDay()}>
                            <span {...style.attrs(valueStyles.label)}>
                                {locale().render(t.context("label")`to`)}
                            </span>
                            <TimeField
                                aria-label={locale().render(t.context("label")`To`)}
                                disabled={properties.disabled === true}
                                value={calendar().lastAt ?? LAST_MINUTE}
                                onValueChange={(lastAt) => {
                                    // keep the time until a whole one is given
                                    if (lastAt !== undefined) {
                                        change({ lastAt });
                                    }
                                }}
                            />
                        </Show>
                    </div>
                    <span {...style.attrs(valueStyles.label)}>
                        {locale().render(t.context("label")`Ends`)}
                    </span>
                    <div {...style.attrs(valueStyles.row, styles.ends)}>
                        <Select
                            aria-label={locale().render(t.context("label")`Ends`)}
                            xstyle={styles.fill}
                            disabled={properties.disabled}
                            value={ending()}
                            onValueChange={(key) => {
                                // end after some repeats, on a date a quarter on, or never
                                const { startsOn } = calendar();
                                if (key === "count") {
                                    end({ count: ENDING_COUNT });
                                } else if (key === "until") {
                                    end({
                                        until: PlainDate.add(startsOn, { months: ENDING_MONTHS }),
                                    });
                                } else {
                                    end({});
                                }
                            }}
                        >
                            <For each={Object.entries(ENDINGS)}>
                                {([key, title]) => (
                                    <SelectItem value={key}>{locale().render(title)}</SelectItem>
                                )}
                            </For>
                        </Select>
                        <Show when={ending() === "count"}>
                            <NumberField
                                aria-label={locale().render(t.context("label")`Repeats`)}
                                xstyle={styles.count}
                                min={1}
                                disabled={properties.disabled}
                                value={calendar().rule.count ?? ENDING_COUNT}
                                onValueChange={(repeats) => end({ count: repeats ?? ENDING_COUNT })}
                            />
                            <span {...style.attrs(valueStyles.label)}>
                                {locale().render(t.context("label")`times`)}
                            </span>
                        </Show>
                        <Show when={ending() === "until"}>
                            <DateField
                                aria-label={locale().render(t.context("label")`Last date`)}
                                disabled={properties.disabled}
                                value={calendar().rule.until}
                                onValueChange={(until) => {
                                    // keep the date until a whole one is given
                                    if (until !== undefined) {
                                        end({ until });
                                    }
                                }}
                            />
                        </Show>
                    </div>
                </div>

                {/* The next occurrences, each a day and a time */}
                <ul
                    {...style.attrs(styles.next)}
                    aria-label={locale().render(t.context("label")`Next dates`)}
                >
                    <For each={next()}>
                        {(at) => (
                            <li {...style.attrs(text.xs, styles.occurrence)}>
                                <span {...style.attrs(styles.day)}>{dayOf(at)}</span>
                                <span {...style.attrs(valueStyles.label)}>
                                    {locale().date(at, { hour: "numeric", minute: "2-digit" })}
                                </span>
                            </li>
                        )}
                    </For>
                </ul>
            </ValueSet>
        </Show>
    );
}
