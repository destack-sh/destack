import { backup } from "@destack/installation/object";
import { t } from "@destack/locale";
import { present, TimeZone } from "@destack/schema";
import * as style from "@destack/style";
import { text } from "@destack/theme/text";
import { color, space, stroke, swatch, weight } from "@destack/theme/tokens.stylex";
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
import { Button } from "../button/index.ts";
import { Card, CardContent, CardFooter } from "../card/index.ts";
import { Icon } from "../icon/index.ts";
import { ObjectFieldValue } from "../value-field/index.ts";
import { type BackupItem, isListed } from "./backups.ts";
import { useBackupHistory } from "./history.tsx";
import { BackupTitle } from "./list.tsx";

/** The action whose title is on a card's link to the page of its restore. */
const restoreBackup = backup.action("restore");

/** The backups in the row, as many as fit side by side beside a sidebar and an inspector. */
const COUNT = 4;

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
        gap: space[1],
        paddingBlock: space[3],
        minWidth: 0,
        position: "relative",
    },
    // give the time and the size the room of a narrow card
    inset: { paddingInline: space[3] },
    selected: { boxShadow: `0 0 0 ${stroke.ring} ${swatch.accentMark}` },
    // cover the card below its button
    open: {
        all: "unset",
        display: "flex",
        alignItems: "center",
        gap: space[2],
        minWidth: 0,
        "::after": { content: "''", position: "absolute", inset: 0 },
    },
    above: { position: "relative", zIndex: 1 },
    title: {
        overflow: "hidden",
        fontWeight: weight.medium,
        textOverflow: "ellipsis",
        whiteSpace: "nowrap",
    },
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

/** Render the latest finished backups of the history side by side, nothing without any. */
export function BackupCards(properties: {
    /** Link to the page that shows what a restore of a backup changes. */
    readonly link: (row: BackupItem) => LinkAttributes;
}): JSX.Element {
    // leave out the copies made before a restore, which the restore undoes
    const { backups, isSelected, select } = useBackupHistory();
    const shown = createMemo(() => backups().filter(isListed).slice(0, COUNT));

    return (
        <Show when={shown().length > 0}>
            <div {...style.attrs(styles.place)}>
                <div data-slot="backup-cards" {...style.attrs(text.sm, styles.cards)}>
                    <For each={shown()} keyed={(row) => row.id}>
                        {(row) => (
                            <BackupCard
                                row={row()}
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

/** Render a backup as a card: its title, time, size, person and restore. */
function BackupCard(properties: {
    /** The backup. */
    readonly row: BackupItem;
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
        const time = properties.row.createdAt;
        const today = now();
        if (today === undefined) {
            return undefined;
        }

        // write a near day in a word
        const { timeZone } = locale();
        const date = TimeZone.date(timeZone, time);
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

    return (
        <Card size="sm" xstyle={[styles.card, properties.isSelected && styles.selected]}>
            <CardContent xstyle={styles.inset}>
                {/* Title */}
                <button
                    type="button"
                    aria-pressed={properties.isSelected ? "true" : "false"}
                    onClick={() => properties.onSelect()}
                    {...style.attrs(styles.open)}
                >
                    <Icon icon="database-backup" />
                    <span {...style.attrs(styles.title)}>
                        {properties.row.title ?? day() ?? <BackupTitle row={properties.row} />}
                    </span>
                </button>

                {/* Time and size */}
                <div {...style.attrs(styles.line)}>
                    <span>{time()}</span>
                    <ObjectFieldValue
                        object={backup}
                        row={properties.row}
                        name="size"
                        properties={{}}
                    />
                </div>
            </CardContent>

            {/* Person and restore */}
            <CardFooter xstyle={[styles.line, styles.inset]}>
                <Show
                    when={properties.row.reason === "person" && properties.row.createdBy}
                    fallback={<span>{locale().render(t.context("label")`Automatic`)}</span>}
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
                <span {...style.attrs(styles.above)}>
                    <Button
                        size="sm"
                        variant="outline"
                        render={(attributes) => <a {...attributes} {...properties.link} />}
                    >
                        {locale().render(present(restoreBackup.title, "a title"))}
                    </Button>
                </span>
            </CardFooter>
        </Card>
    );
}
