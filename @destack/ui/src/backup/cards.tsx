import type { IconName } from "@destack/icon";
import { Backup, backup } from "@destack/installation/object";
import { type Message, t } from "@destack/locale";
import { present, TimeZone } from "@destack/schema";
import * as style from "@destack/style";
import { text } from "@destack/theme/text";
import { color, radius, space, stroke, swatch, weight } from "@destack/theme/tokens.stylex";
import {
    createMemo,
    For,
    type JSX,
    type LinkAttributes,
    Show,
    useLocale,
    useNow,
} from "@destack/view";
import { SubjectAvatar, SubjectTitle } from "../avatar/index.ts";
import { AsyncBoundary } from "../boundary/index.ts";
import { Spinner } from "../spinner/index.ts";
import { Button } from "../button/index.ts";
import { Card } from "../card/index.ts";
import { Icon } from "../icon/index.ts";
import { ObjectFieldValue } from "../value-field/index.ts";
import { type BackupItem, isListed } from "./backups.ts";
import { useBackupHistory } from "./history.tsx";
import { BackupCount, useInstalledPackages } from "./contents.tsx";
import { BackupState, BackupTitle } from "./list.tsx";

/** The action whose title is on a card's link to the page of its restore. */
const restoreBackup = backup.action("restore");

/** Who or what made a backup without a person. */
const MAKERS = {
    schedule: { icon: "calendar-clock", title: t.context("label")`Automatic` },
    import: { icon: "file-up", title: t.context("label")`Imported` },
} as const satisfies Readonly<Record<string, { readonly icon: IconName; readonly title: Message }>>;

/** The backups in the row, as many as fit side by side beside a sidebar and an inspector. */
const COUNT = 4;

/** The width and height of a state's mark, as high as two lines of small text. */
const MARK = "2.25rem";

/** The width of a card that scrolls, wide enough for a time, a size and a button. */
const WIDTH = "12.5rem";

/** The width of a list that has room for three cards but not for four. */
const THREE = "@container (34rem < width <= 52rem)";

/** The width of a list too narrow for three cards, which scrolls. */
const FEW = "@container (width <= 34rem)";

/** The styles of the cards. */
const styles = style.create({
    // scroll sideways where the cards do not fit
    cards: {
        display: "grid",
        gridAutoFlow: "column",
        gridAutoColumns: {
            default: `calc((100% - 3 * ${space[2]}) / 4)`,
            [THREE]: `calc((100% - 2 * ${space[2]}) / 3)`,
            [FEW]: WIDTH,
        },
        gap: space[2],
        overflowX: "auto",
        // leave room for the ring of a selected card
        padding: stroke.ring,
        margin: `calc(-1 * ${stroke.ring})`,
        scrollbarWidth: "none",
    },
    place: { containerType: "inline-size" },
    card: {
        // leave out the fourth where three fit
        display: { default: null, ":nth-child(4)": { default: null, [THREE]: "none" } },
        gap: 0,
        paddingBlock: 0,
        minWidth: 0,
        position: "relative",
        overflow: "hidden",
    },
    body: { display: "grid", gap: space[2], padding: space[3], paddingBlockEnd: space[1] },
    // leave the padding below to the button
    footer: {
        minHeight: "2rem",
        paddingInlineStart: space[3],
        paddingInlineEnd: space[1],
        paddingBlockEnd: space[1],
    },
    // mark the state beside the title and the time
    heading: {
        display: "grid",
        gridTemplateColumns: "auto minmax(0, 1fr)",
        columnGap: space[2],
        alignItems: "center",
    },
    mark: {
        gridRow: "1 / span 2",
        display: "grid",
        placeItems: "center",
        width: MARK,
        height: MARK,
        borderRadius: radius.full,
        backgroundColor: color.muted,
        color: color.mutedForeground,
    },
    done: { backgroundColor: swatch.successTint, color: swatch.successTintText },
    alert: { backgroundColor: swatch.destructiveTint, color: swatch.destructiveTintText },
    time: { color: color.mutedForeground, whiteSpace: "nowrap" },
    reason: { color: swatch.destructiveText },
    state: { minWidth: 0, overflow: "hidden", textOverflow: "ellipsis" },
    figure: { flexShrink: 0, fontVariantNumeric: "tabular-nums" },
    selected: { boxShadow: `0 0 0 ${stroke.ring} ${swatch.accentMark}` },
    // cover the card below its button
    open: {
        all: "unset",
        minWidth: 0,
        overflow: "hidden",
        textAlign: "start",
        fontWeight: weight.medium,
        textOverflow: "ellipsis",
        whiteSpace: "nowrap",
        "::after": { content: "''", position: "absolute", inset: 0 },
    },
    above: { position: "relative", zIndex: 1 },
    line: {
        display: "flex",
        alignItems: "center",
        justifyContent: "space-between",
        gap: space[2],
        color: color.mutedForeground,
        whiteSpace: "nowrap",
    },
    person: { display: "inline-flex", alignItems: "center", gap: space[1], minWidth: 0 },
});

/** Render the latest backups of the history side by side, nothing without any. */
export function BackupCards(properties: {
    /** Link to the page that shows what a restore of a backup changes. */
    readonly link: (row: BackupItem) => LinkAttributes;
}): JSX.Element {
    // list the complete ones, after the last one while it runs or once it failed
    const { backups, isSelected, select } = useBackupHistory();
    const packages = useInstalledPackages();
    const shown = createMemo(() =>
        backups()
            .filter(({ reason }) => reason !== "restore")
            .filter((row, index) => index === 0 || isListed(row))
            .slice(0, COUNT),
    );

    return (
        <Show when={shown().length > 0}>
            <div {...style.attrs(styles.place)}>
                <div data-slot="backup-cards" {...style.attrs(text.sm, styles.cards)}>
                    <For each={shown()} keyed={(row) => row.id}>
                        {(row) => (
                            <BackupCard
                                row={row()}
                                packages={packages()}
                                isSelected={isSelected(row().id)}
                                onSelect={() => select(row().id)}
                                link={properties.link(row())}
                            />
                        )}
                    </For>
                </div>
            </div>
        </Show>
    );
}

/** Render a backup as a card: how it stands, what it has, who made it and its restore. */
function BackupCard(properties: {
    /** The backup. */
    readonly row: BackupItem;
    /** The packages of the apps in the space. */
    readonly packages: ReadonlySet<string>;
    /** Whether it is the selected one. */
    readonly isSelected: boolean;
    /** Select it. */
    readonly onSelect: () => void;
    /** The link to the page that shows what its restore changes. */
    readonly link: LinkAttributes;
}): JSX.Element {
    // follow the clock
    const locale = useLocale();
    const now = useNow({ minutes: 1 });

    // call one without a title by its day, and write the day beside the time of the others
    const day = () => {
        // wait for the clock
        const today = now();
        if (today === undefined) {
            return undefined;
        }

        // write a near day in a word
        const { timeZone } = locale();
        const date = TimeZone.date(timeZone, properties.row.createdAt);
        const current = TimeZone.date(timeZone, today);
        const options = { day: "numeric", month: "short" } as const;

        return locale().capitalize(locale().nearDay(date, current, options));
    };
    const time = () => {
        const clock = locale().date(properties.row.createdAt, { timeStyle: "short" });

        return [properties.row.title === null ? undefined : day(), clock]
            .filter((word) => word !== undefined)
            .join(", ");
    };
    const isFailed = () => Backup.isFailed(properties.row);
    const isRunning = () => ["copying", "restoring"].includes(Backup.phase(properties.row));

    return (
        <Card size="sm" xstyle={[styles.card, properties.isSelected && styles.selected]}>
            <div {...style.attrs(styles.body)}>
                {/* State, title and time */}
                <div {...style.attrs(styles.heading)}>
                    <span
                        {...style.attrs(
                            styles.mark,
                            !isRunning() && (isFailed() ? styles.alert : styles.done),
                        )}
                    >
                        <Show
                            when={isRunning()}
                            fallback={<Icon icon={isFailed() ? "triangle-alert" : "check"} />}
                        >
                            <Spinner />
                        </Show>
                    </span>
                    <button
                        type="button"
                        aria-pressed={properties.isSelected ? "true" : "false"}
                        onClick={() => properties.onSelect()}
                        {...style.attrs(styles.open)}
                    >
                        {properties.row.title ?? day() ?? <BackupTitle row={properties.row} />}
                    </button>
                    <span {...style.attrs(styles.time)}>{time()}</span>
                </div>

                {/* Contents and size */}
                <div {...style.attrs(styles.line)}>
                    <span {...style.attrs(styles.state, isFailed() && styles.reason)}>
                        <BackupState row={properties.row}>
                            <BackupCount row={properties.row} packages={properties.packages} />
                        </BackupState>
                    </span>
                    <Show when={properties.row.size !== null}>
                        <span {...style.attrs(styles.figure)}>
                            <ObjectFieldValue
                                object={backup}
                                row={properties.row}
                                name="size"
                                properties={{}}
                            />
                        </span>
                    </Show>
                </div>
            </div>

            {/* Person and restore */}
            <div {...style.attrs(styles.line, styles.footer)}>
                <BackupMaker row={properties.row} />
                <Show when={properties.row.copiedAt !== null}>
                    <span {...style.attrs(styles.above)}>
                        <Button
                            size="sm"
                            variant="ghost"
                            render={(attributes) => <a {...attributes} {...properties.link} />}
                        >
                            {locale().render(present(restoreBackup.title, "a title"))}
                        </Button>
                    </span>
                </Show>
            </div>
        </Card>
    );
}

/** Render the person who made a backup, else that the schedule or an import did. */
function BackupMaker(properties: {
    /** The backup. */
    readonly row: BackupItem;
}): JSX.Element {
    const locale = useLocale();
    const maker = () => MAKERS[properties.row.reason === "import" ? "import" : "schedule"];

    return (
        <Show
            when={properties.row.reason === "person" && properties.row.createdBy}
            fallback={
                <span {...style.attrs(styles.person)}>
                    <Icon icon={maker().icon} />
                    {locale().render(maker().title)}
                </span>
            }
        >
            {(subject) => (
                <AsyncBoundary fallback={<span />}>
                    <span {...style.attrs(styles.person)}>
                        <SubjectAvatar subject={subject()} size="xs" />
                        <SubjectTitle subject={subject()} />
                    </span>
                </AsyncBoundary>
            )}
        </Show>
    );
}
