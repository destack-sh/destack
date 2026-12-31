import type { IconName } from "@destack/icon";
import { type Message, plural, t } from "@destack/locale";
import { PlainDate, TimeZone } from "@destack/schema";
import * as style from "@destack/style";
import { state } from "@destack/theme/state";
import { swatches } from "@destack/theme/swatch";
import { text } from "@destack/theme/text";
import { color, radius, space, swatch, weight } from "@destack/theme/tokens.stylex";
import { Button } from "@destack/ui/button";
import { Card } from "@destack/ui/card";
import { Icon } from "@destack/ui/icon";
import { createSignal, For, Show, useLocale } from "@destack/view";
import { type Backup, useDemo } from "./demo";
import { type Act, type Change, TYPES } from "./object";
import { ContactFace, iconOf, part, RowGroup, RowList } from "./part";
import { windows } from "./window.stylex";

/** The days the history draws: five weeks, so each weekday is in one column of dates. */
const DAYS = 35;

/** The days of a week, one of which has its date below. */
const WEEK = 7;

/** The least height of a day's bar in percent, so one change shows beside many. */
const LEAST = 8;

/** The backups side by side above the changes. */
const CARDS = 3;

/** The words for what a change did. */
const ACTS: Readonly<Record<Act, Message>> = {
    created: t.context("label")`Created`,
    edited: t.context("label")`Edited`,
    commented: t.context("label")`Commented`,
};

/** A line of the history: a change, or a backup between the changes. */
type HistoryLine = { readonly at: number; readonly change: Change | null };

/** Draw the history of your space: its days, its backups, and every change in every app. */
export function History() {
    // read the changes and the backups, the latest first
    const demo = useDemo();
    const locale = useLocale();
    const dateOf = (at: number) => TimeZone.date(demo().story.zone, at);
    const lines = (): readonly HistoryLine[] =>
        [
            ...demo()
                .space.changes.all()
                .map((change) => ({ at: change.at, change })),
            ...demo()
                .backups()
                .map(({ at }) => ({ at, change: null })),
        ].toReversed();

    // list the lines of each day, only those of the day chosen if any
    const [chosen, setChosen] = createSignal<PlainDate | undefined>(undefined);
    const days = () =>
        [...Map.groupBy(lines(), ({ at }) => dateOf(at))]
            .filter(([date]) => chosen() === undefined || date === chosen())
            .toSorted(([one], [other]) => (one < other ? 1 : -1))
            .map(([date, all]) => ({
                date,
                lines: all.toSorted((one, other) => other.at - one.at),
            }));
    const titleOf = (date: PlainDate) => {
        const options = { weekday: "short", day: "numeric", month: "long" } as const;

        return locale().capitalize(locale().nearDay(date, demo().story.monday, options));
    };

    return (
        <RowList>
            {/* Days */}
            <Days
                lines={lines()}
                dateOf={dateOf}
                titleOf={titleOf}
                chosen={chosen()}
                onChoose={(date) => setChosen((last) => (last === date ? undefined : date))}
            />

            {/* Backups */}
            <RowGroup>{locale().render(t.context("title")`Backups`)}</RowGroup>
            <div data-note="backups" {...style.attrs(styles.cards)}>
                <For each={demo().backups().slice(0, CARDS)}>
                    {(backup) => <BackupCard backup={backup} title={titleOf(dateOf(backup.at))} />}
                </For>
            </div>

            {/* Changes */}
            <For each={days()} keyed={({ date }) => date}>
                {(day) => (
                    <section>
                        <RowGroup>{titleOf(day().date)}</RowGroup>
                        <For each={day().lines}>
                            {(line) => (
                                <Show when={line.change} fallback={<BackupLine at={line.at} />}>
                                    {(change) => <ChangeRow change={change()} />}
                                </Show>
                            )}
                        </For>
                    </section>
                )}
            </For>
        </RowList>
    );
}

/** Draw the latest days as bars of their changes, with a dot on each day with a backup. */
function Days(properties: {
    readonly lines: readonly HistoryLine[];
    readonly dateOf: (at: number) => PlainDate;
    readonly titleOf: (date: PlainDate) => string;
    readonly chosen: PlainDate | undefined;
    readonly onChoose: (date: PlainDate) => void;
}) {
    // count the changes of each day up to today
    const demo = useDemo();
    const locale = useLocale();
    const days = () => {
        const byDate = Map.groupBy(properties.lines, ({ at }) => properties.dateOf(at));

        return Array.from({ length: DAYS }, (_, index) => {
            // tell the backups from the changes
            const date = PlainDate.add(demo().story.monday, { days: index + 1 - DAYS });
            const all = byDate.get(date) ?? [];
            const count = all.filter(({ change }) => change !== null).length;

            return { date, count, hasBackup: count < all.length };
        });
    };
    const most = () => Math.max(1, ...days().map(({ count }) => count));

    // describe the day under the pointer, else the one chosen, else today
    const [pointed, setPointed] = createSignal<PlainDate | undefined>(undefined);
    const described = () => pointed() ?? properties.chosen ?? demo().story.monday;
    const count = () => days().find(({ date }) => date === described())?.count ?? 0;

    return (
        <div {...style.attrs(text.xs, styles.days)}>
            {/* Day and count */}
            <span>
                <b {...style.attrs(styles.strong)}>{properties.titleOf(described())}</b>{" "}
                <span {...style.attrs(part.quiet)}>
                    {locale().render(
                        t`${plural(count(), { one: "# change", other: "# changes" })}`,
                    )}
                </span>
            </span>

            {/* Bars and dots */}
            <div {...style.attrs(styles.row)} onPointerLeave={() => setPointed(undefined)}>
                <For each={days()} keyed={({ date }) => date}>
                    {(day) => (
                        <button
                            type="button"
                            aria-label={properties.titleOf(day().date)}
                            aria-pressed={day().date === properties.chosen ? "true" : "false"}
                            onPointerEnter={() => setPointed(day().date)}
                            onClick={() => properties.onChoose(day().date)}
                            {...style.attrs(
                                state.focus,
                                styles.day,
                                day().date === described() && styles.described,
                            )}
                        >
                            <span
                                {...style.attrs(
                                    styles.bar(
                                        day().count === 0
                                            ? "0"
                                            : `${String(Math.max(LEAST, (100 * day().count) / most()))}%`,
                                    ),
                                )}
                            />
                            <span {...style.attrs(styles.dot, day().hasBackup && styles.marked)} />
                        </button>
                    )}
                </For>
            </div>

            {/* A date each week */}
            <div {...style.attrs(styles.row, part.quiet)}>
                <For each={days().filter((_, index) => index % WEEK === 0)}>
                    {({ date }) => (
                        <span {...style.attrs(styles.week)}>
                            {locale().plainDate(date, { day: "numeric", month: "short" })}
                        </span>
                    )}
                </For>
            </div>
        </div>
    );
}

/** Draw a backup as a card: when and by whom it was made, what changed since, its restore. */
function BackupCard(properties: { readonly backup: Backup; readonly title: string }) {
    // compare the space with it
    const demo = useDemo();
    const locale = useLocale();
    const changed = () => demo().space.difference(properties.backup.contents);

    // find who made it
    const maker = () => {
        const { by } = properties.backup;

        return by === null ? undefined : demo().space.contacts.find(by)?.title;
    };

    return (
        <Card size="sm" xstyle={styles.card}>
            {/* State, day, time and maker */}
            <div {...style.attrs(styles.heading, styles.body)}>
                <span {...style.attrs(styles.done)}>
                    <Icon icon="check" />
                </span>
                <b {...style.attrs(part.line, styles.strong)}>{properties.title}</b>
                <span {...style.attrs(text.xs, part.quiet, part.line)}>
                    <Time at={properties.backup.at} />
                    {" · "}
                    {maker() ?? locale().render(t.context("label")`Automatic`)}
                </span>
            </div>

            {/* What changed since */}
            <span {...style.attrs(text.xs, part.quiet, part.line, styles.body)}>
                {locale().render(
                    changed() === 0
                        ? t`nothing changed since`
                        : t`${plural(changed(), { one: "# object changed since", other: "# objects changed since" })}`,
                )}
            </span>

            {/* Restore */}
            <div {...style.attrs(styles.restore, styles.body)}>
                <Button
                    size="sm"
                    variant="outline"
                    data-note="restore"
                    onClick={() => demo().space.restore(properties.backup.contents)}
                >
                    {locale().render(t.context("action")`Restore`)}
                </Button>
            </div>
        </Card>
    );
}

/** Draw a backup between the changes before and after it. */
function BackupLine(properties: { readonly at: number }) {
    const locale = useLocale();

    return (
        <div {...style.attrs(text.xs, styles.line, part.quiet)}>
            <Icon icon="database-backup" size={14} />
            {locale().render(t.context("title")`Backup`)}
            <span {...style.attrs(part.end)}>
                <Time at={properties.at} />
            </span>
        </div>
    );
}

/** Draw a change: its object with a comment on it, its undo, what it did, by whom, and when. */
function ChangeRow(properties: { readonly change: Change }) {
    // find its object
    const demo = useDemo();
    const locale = useLocale();
    const object = () => demo().space.find(properties.change.object);
    const icon = (): IconName => {
        const found = object();

        return found === undefined ? "trash-2" : iconOf(found);
    };
    const hue = () => {
        const found = object();

        return found === undefined ? undefined : swatches[TYPES[found.type].hue].mark;
    };

    // move the task back while it is where the change left it
    const undo = () => {
        const { object: id, before } = properties.change;
        const last = demo()
            .space.changes.all()
            .findLast((each) => each.object === id && each.before !== null);

        return before === null || last?.id !== properties.change.id
            ? undefined
            : () =>
                  demo().space.move(
                      id,
                      "florian",
                      before,
                      locale().render(t.context("label")`undid this`),
                  );
    };

    return (
        <div data-change={properties.change.object} {...style.attrs(text.sm, styles.line)}>
            <span {...style.attrs(part.fixed, styles.icon(hue() ?? color.mutedForeground))}>
                <Icon icon={icon()} />
            </span>
            <button
                type="button"
                onClick={() => {
                    const found = object();
                    if (found !== undefined) {
                        demo().open(found);
                    }
                }}
                {...style.attrs(state.focus, part.line, styles.title)}
            >
                {object()?.title}
                <Show when={properties.change.act === "commented"}>
                    <span {...style.attrs(part.quiet)}> {properties.change.text}</span>
                </Show>
            </button>
            <Show when={undo()}>
                {(run) => (
                    <Button
                        isIconOnly
                        size="sm"
                        variant="ghost"
                        data-note="undo"
                        aria-label={locale().render(t.context("action")`Undo`)}
                        onClick={() => run()()}
                    >
                        <Icon icon="undo-2" />
                    </Button>
                )}
            </Show>
            <span {...style.attrs(part.quiet, part.wide, styles.act)}>
                {locale().render(ACTS[properties.change.act])}
            </span>
            <span data-note="caller" {...style.attrs(styles.caller)}>
                <Caller id={properties.change.by} />
            </span>
            <span {...style.attrs(part.quiet, styles.time)}>
                <Time at={properties.change.at} />
            </span>
        </div>
    );
}

/** Draw who made a change: the avatar and the name. */
function Caller(properties: { readonly id: string }) {
    const demo = useDemo();

    return (
        <>
            <ContactFace id={properties.id} />
            <span {...style.attrs(part.line, part.wide)}>
                {demo().space.contacts.find(properties.id)?.title}
            </span>
        </>
    );
}

/** Write the time of a day. */
function Time(properties: { readonly at: number }) {
    const demo = useDemo();
    const locale = useLocale();

    return (
        <>
            {locale().date(properties.at, {
                hour: "numeric",
                minute: "2-digit",
                timeZone: demo().story.zone,
            })}
        </>
    );
}

/** The styles of the history. */
const styles = style.create({
    strong: { fontWeight: weight.medium },
    days: {
        display: "grid",
        gap: space[1],
        paddingBlockEnd: space[1],
        paddingBlockStart: space[2],
        paddingInline: space[2],
    },
    row: { display: "flex" },
    // press anywhere in a day's column
    day: {
        alignItems: "center",
        backgroundColor: "transparent",
        blockSize: "3.5rem",
        borderRadius: radius[1],
        borderWidth: 0,
        display: "grid",
        flex: "1 1 0",
        gap: space[1],
        gridTemplateRows: "minmax(0, 1fr) auto",
        justifyItems: "center",
        minWidth: 0,
        padding: 0,
    },
    described: { backgroundColor: color.hover },
    bar: (height: string) => ({
        alignSelf: "end",
        backgroundColor: `color-mix(in oklab, ${color.foreground} 28%, transparent)`,
        blockSize: height,
        borderRadius: "2px",
        inlineSize: "60%",
        maxInlineSize: "10px",
    }),
    dot: { blockSize: "5px", borderRadius: radius.full, inlineSize: "5px" },
    marked: { backgroundColor: color.foreground },
    week: { flex: "1 1 0", minWidth: 0, whiteSpace: "nowrap" },
    // scroll sideways where the cards do not fit
    cards: {
        display: "grid",
        gap: space[2],
        gridAutoColumns: { default: "minmax(0, 1fr)", [windows.narrow]: "11rem" },
        gridAutoFlow: "column",
        marginInline: space[2],
        overflowX: { default: "visible", [windows.narrow]: "auto" },
        scrollbarWidth: "none",
    },
    card: { display: "grid", gap: space[2], minWidth: 0, paddingBlock: space[3] },
    body: { paddingInline: space[3] },
    // mark the state beside the day and the time
    heading: {
        alignItems: "center",
        columnGap: space[2],
        display: "grid",
        gridTemplateColumns: "auto minmax(0, 1fr)",
    },
    done: {
        backgroundColor: swatch.successTint,
        blockSize: "2rem",
        borderRadius: radius.full,
        color: swatch.successTintText,
        display: "grid",
        gridRow: "1 / span 2",
        inlineSize: "2rem",
        placeItems: "center",
    },
    restore: { display: "grid" },
    line: {
        alignItems: "center",
        display: "flex",
        gap: space[2],
        minBlockSize: "2rem",
        paddingInline: space[2],
    },
    icon: (mark: string) => ({ color: mark, display: "inline-flex" }),
    title: {
        backgroundColor: "transparent",
        borderWidth: 0,
        color: "inherit",
        cursor: "pointer",
        flexGrow: 1,
        padding: 0,
        textAlign: "start",
    },
    // line up what each change did, by whom, and when
    act: { flexShrink: 0, inlineSize: "5.5rem" },
    caller: {
        alignItems: "center",
        display: "flex",
        flexShrink: 0,
        gap: space[2],
        inlineSize: { default: "6rem", [windows.narrow]: "auto" },
    },
    time: {
        flexShrink: 0,
        fontVariantNumeric: "tabular-nums",
        minInlineSize: "4.25rem",
        textAlign: "end",
        whiteSpace: "nowrap",
    },
});
