import {
    Backup,
    backup,
    BACKUP_INCOMPLETE,
    BACKUP_PHASES,
    BACKUP_REASONS,
    BACKUP_STEP_TITLES,
    installation,
    RESTORED_CONDITION,
} from "@destack/installation/object";
import { argument, plural, t } from "@destack/locale";
import { revision } from "@destack/object";
import { present } from "@destack/schema";
import * as style from "@destack/style";
import { media } from "@destack/style/media.stylex";
import { color, space, swatch } from "@destack/theme/tokens.stylex";
import {
    type Accessor,
    createContext,
    createMemo,
    type JSX,
    type LayoutQuery,
    Show,
    useClient,
    useContext,
    useLocale,
    useQuery,
} from "@destack/view";
import { ActionButton } from "../action/index.ts";
import type { ActivitySessionRow } from "../activity/index.ts";
import { Icon } from "../icon/index.ts";
import {
    ObjectListItem,
    ObjectListItemAvatar,
    ObjectListItemByline,
    ObjectListItemContent,
    ObjectListItemControl,
    ObjectListItemEnd,
    ObjectListItemLast,
    type ObjectListItemProperties,
    ObjectListItemSubtitle,
    ObjectListItemTitle,
} from "../object-list/index.ts";
import { RevisionLayout } from "../revision/index.ts";
import { type BackupItem, useBackups, useRestoring } from "./backups.ts";
import { BackupContents, BackupSize } from "./contents.tsx";
import { isBackupRevision } from "./filter.tsx";
import { restoreBackup } from "./restore.tsx";

/** The width of a time of the day, such as "12:30 PM", its 8 characters 7 pixels. */
const TIME = "3.5rem";

/** The width of a person's name, two words of 7 characters 7 pixels wide. */
const CALLER = "6.5rem";

/** The width of a list whose rows stack their values below the title. */
const STACKED = "@container object-list (width <= 28rem)";

/** The width of the restore's button, a small square with its gap. */
const RESTORE = "1.75rem";

/** The title of a backup without one of its own. */
const BACKUP = t.context("title")`Backup`;

/** The steps of a restore that does not fail, in order. */
const STEPS: readonly string[] = ["copy", "write", "record"];

/** The place of a step among the others, such as "2 of 3". */
const PLACE = t.context("label")`${argument("place")} of ${argument("count")}`;

/** The label of the button that undoes a restore. */
const UNDO = t.context("action")`Undo`;

/** The title of the automatic backups of a day in one row. */
const FOLDED = t`${plural(argument("count"), { one: "# backup", other: "# backups" })}`;

/** The styles of a backup's row in a history. */
const styles = style.create({
    // leave the room to the backup
    caller: { maxWidth: { default: CALLER, [STACKED]: "none" } },
    // read the icon and the title as one
    title: {
        display: "flex",
        alignItems: "center",
        gap: space[2],
        minWidth: 0,
    },
    // quiet one the space made by itself
    quiet: { color: color.mutedForeground },
    failed: { color: swatch.destructiveTintText },
    // end a long title in an ellipsis before the counts
    words: { minWidth: 0, overflow: "hidden", textOverflow: "ellipsis" },
    whole: {
        flexBasis: { default: "auto", [STACKED]: "100%" },
        flexShrink: { default: 0, [STACKED]: 1 },
    },
    // cut the counts before the title, which shrinks by 999
    counts: {
        flexBasis: { default: "auto", [STACKED]: "100%" },
        flexShrink: { default: 1_000_000, [STACKED]: 1 },
        minWidth: 0,
        overflow: "hidden",
        textOverflow: "ellipsis",
        whiteSpace: "nowrap",
    },
    // line up the sizes before the restore's button
    size: {
        marginInlineEnd: { default: RESTORE, [STACKED]: 0 },
        color: color.mutedForeground,
        fontVariantNumeric: "tabular-nums",
    },
    // stand before the time, or below it in a narrow list
    restore: {
        position: "absolute",
        insetInlineEnd: { default: `calc(${space.rowInset} + ${TIME})`, [STACKED]: space.rowInset },
    },
    // stand on the row pointed at, and always under a finger
    pointed: {
        opacity: {
            default: 1,
            [media.hover]: {
                default: 1,
                ":is([role=row]:not(:hover):not(:focus-within) *)": 0,
            },
        },
    },
});

/** What the rows of a history read once. */
interface HistoryBackups {
    /** The backups of the space by identifier. */
    readonly backups: Accessor<ReadonlyMap<string, BackupItem>>;
    /** The packages of the apps in the space. */
    readonly packages: Accessor<ReadonlySet<string>>;
    /** The identifiers of the backups whose restore is undone. */
    readonly undone: Accessor<ReadonlySet<string>>;
    /** Whether a restore closes the space. */
    readonly isRestoring: Accessor<boolean>;
}

/** What the rows of a history read once, null outside one. */
const BackupsContext = createContext<HistoryBackups | null>(null);

/** Render a history with its backups, whose automatic ones of a day fold into one row. */
export function BackupHistory(properties: {
    /** The revisions, by the layout shown. */
    readonly query: LayoutQuery<ActivitySessionRow>;
}): JSX.Element {
    // read the backups once for all rows
    const client = useClient({ installation });
    const rows = useBackups();
    const isRestoring = useRestoring();
    const backups = createMemo(
        () => new Map<string, BackupItem>(rows().map((row) => [row.id, row])),
    );
    const pageOf = (row: ActivitySessionRow) => {
        // open the backup that a restore restored, else the changed object
        const restored = isBackupRevision(row) ? backups().get(row.parent.id)?.undoes : undefined;

        return restored ?? { ...row.parent, scope: row.scope };
    };
    const undone = createMemo(
        () => new Set(rows().flatMap(({ undoes }) => (undoes === null ? [] : [undoes.id]))),
    );
    const installations = useQuery(() => client.installation.findMany());
    const packages = createMemo(() => new Set(installations().map(({ packageId }) => packageId)));
    const isAutomatic = (row: ActivitySessionRow) => {
        const found = isBackupRevision(row) ? backups().get(row.parent.id) : undefined;

        return found?.reason === "schedule" && Backup.phase(found) === "copied";
    };

    return (
        <BackupsContext value={{ backups, packages, undone, isRestoring }}>
            <RevisionLayout
                query={properties.query}
                row={(item) =>
                    isBackupRevision(item.item) ? <BackupRevision {...item} /> : undefined
                }
                folds={(row, previous) => isAutomatic(row) && isAutomatic(previous)}
                page={pageOf}
                isReadOnly={isRestoring()}
            />
        </BackupsContext>
    );
}

/** Render a backup or a restore in a history: who made it, how far it is, and what to do. */
export function BackupRevision(
    properties: ObjectListItemProperties<ActivitySessionRow>,
): JSX.Element {
    // read the backup, and the one that it was made before the restore of
    const locale = useLocale();
    const history = present(useContext(BackupsContext), "a history around a backup");
    const { backups, packages, undone } = history;
    const found = () => backups().get(properties.item.parent.id);
    const restored = () => backups().get(found()?.undoes?.id ?? "");
    const isAutomatic = () => found()?.reason === "schedule";
    const value = (name: string) => ({
        object: revision,
        row: properties.item,
        name,
        properties: {},
    });

    // report whether the restore that made it is under way
    const isRestoring = () => {
        const request = restored()?.restore?.requestId;

        return request !== undefined && request === found()?.requestId;
    };

    // report whether the restore that made it is undone
    const isUndone = () => {
        const row = found();

        return row?.reason === "restore" && undone().has(row.id);
    };

    // read how far the backup is, or the restore that made it
    const state = (): string | undefined => {
        // find the restore under way
        const row = found();
        const running = restored()?.restore;

        // write the step of the restore, whether it is undone, or the phase
        if (row === undefined) {
            return undefined;
        } else if (isRestoring() && running !== undefined && running !== null) {
            const title = locale().render(BACKUP_STEP_TITLES[running.step]);
            const place = STEPS.indexOf(running.step) + 1;
            const values = { place, count: STEPS.length };

            return place === 0 ? title : `${title}, ${locale().render(PLACE, values)}`;
        } else if (isUndone()) {
            return locale().render(t.context("label")`Undone`);
        } else if (row.conditions[RESTORED_CONDITION]?.status === "false") {
            const isPartial = row.conditions[RESTORED_CONDITION].reason === BACKUP_INCOMPLETE;

            return locale().render(BACKUP_PHASES[isPartial ? "partial" : "unrestored"].title);
        } else {
            const phase = Backup.phase(row);
            const title = phase === "failed" ? Backup.failure(row) : BACKUP_PHASES[phase].title;

            return phase === "copied" || title === undefined ? undefined : locale().render(title);
        }
    };
    const isFailed = () => {
        const row = found();

        return row !== undefined && Backup.remedy(row) !== undefined;
    };

    return (
        <ObjectListItem {...properties}>
            <ObjectListItemControl />
            <ObjectListItemAvatar {...value("caller")} />
            <ObjectListItemContent>
                <ObjectListItemByline {...value("caller")} xstyle={styles.caller} />
                <Show when={found()}>
                    {(row) => (
                        <>
                            {/* What it is */}
                            <ObjectListItemTitle
                                xstyle={[
                                    styles.title,
                                    isFailed() ? styles.failed : isAutomatic() && styles.quiet,
                                ]}
                            >
                                <Icon
                                    icon={
                                        row().reason === "restore" ? "history" : "database-backup"
                                    }
                                />
                                <Show
                                    when={properties.isParent && properties.isFolded}
                                    fallback={
                                        <span {...style.attrs(styles.words)}>
                                            <BackupTitle row={row()} restored={restored()} />
                                        </span>
                                    }
                                >
                                    {locale().render(FOLDED, { count: properties.count + 1 })}
                                </Show>
                            </ObjectListItemTitle>

                            {/* How far it is, else what it has */}
                            <ObjectListItemSubtitle
                                xstyle={state() === undefined ? styles.counts : styles.whole}
                            >
                                <Show
                                    when={state()}
                                    fallback={
                                        <Show when={row().reason !== "restore"}>
                                            <BackupContents row={row()} packages={packages()} />
                                        </Show>
                                    }
                                >
                                    {(shown) => <>{locale().capitalize(shown())}</>}
                                </Show>
                            </ObjectListItemSubtitle>

                            {/* Size */}
                            <ObjectListItemEnd xstyle={styles.size}>
                                <Show when={row().reason !== "restore"}>
                                    <BackupSize row={row()} />
                                </Show>
                            </ObjectListItemEnd>

                            {/* Restore, or undo of a restore */}
                            <Show when={row().copiedAt !== null && !isRestoring() && !isUndone()}>
                                <ObjectListItemEnd
                                    xstyle={[
                                        styles.restore,
                                        row().reason !== "restore" && styles.pointed,
                                    ]}
                                >
                                    <BackupRestoreButton
                                        row={row()}
                                        isIconOnly={row().reason !== "restore"}
                                        disabled={history.isRestoring()}
                                        variant="ghost"
                                    />
                                </ObjectListItemEnd>
                            </Show>
                        </>
                    )}
                </Show>
                <ObjectListItemLast {...value("endedAt")} />
            </ObjectListItemContent>
        </ObjectListItem>
    );
}

/** Render the button that restores a backup, or undoes the restore that a copy was made before. */
export function BackupRestoreButton(properties: {
    /** The backup. */
    readonly row: Pick<Backup, "id" | "scope" | "reason">;
    /** Whether the icon stands alone. */
    readonly isIconOnly?: boolean;
    /** The look. */
    readonly variant: "ghost" | "outline";
    /** Whether the space is closed by another restore. */
    readonly disabled?: boolean;
}): JSX.Element {
    // title it by what the backup is
    const locale = useLocale();
    const isUndo = () => properties.row.reason === "restore";
    const title = () => locale().render(isUndo() ? UNDO : present(restoreBackup.title, "a title"));

    return (
        <ActionButton
            action={restoreBackup}
            given={restoreBackup.on([backup.reference(properties.row.scope, properties.row.id)])}
            isIconOnly={properties.isIconOnly ?? false}
            icon={isUndo() ? "undo-2" : "history"}
            size="sm"
            variant={properties.variant}
            disabled={properties.disabled ?? false}
            aria-label={title()}
        >
            {title()}
        </ActionButton>
    );
}

/** Render a backup's title, else what it is, or which backup its restore restored. */
export function BackupTitle(properties: {
    /** The backup. */
    readonly row: Pick<
        Backup,
        "title" | "reason" | "copiedAt" | "restore" | "conditions" | "requestId"
    >;
    /** The backup that a restore restored, absent for another backup or a deleted one. */
    readonly restored?: Pick<Backup, "title" | "reason" | "createdAt" | "restore"> | undefined;
}): JSX.Element {
    const locale = useLocale();
    const title = () => {
        // write what a restore did
        const { row, restored } = properties;
        if (row.reason === "restore" && restored !== undefined) {
            const day = locale().date(restored.createdAt, {
                dateStyle: "medium",
                timeStyle: "short",
            });

            // write the restore under way, the undo of one, an import, or the backup restored
            const values = { title: restored.title ?? day };
            const running = restored.restore?.requestId;
            if (running !== undefined && running === row.requestId) {
                return locale().render(t.context("title")`Restoring ${argument("title")}`, values);
            } else if (restored.reason === "restore") {
                return locale().render(t.context("title")`Undid a restore`);
            } else if (restored.reason === "import") {
                return locale().render(t.context("title")`Imported ${argument("title")}`, values);
            } else {
                return locale().render(t.context("title")`Restored ${argument("title")}`, values);
            }
        }

        // call one that a person or the schedule made a backup, as its byline has the rest
        const isPlain = ["person", "schedule"].includes(row.reason);
        const plain = Backup.phase(row) === "failed" ? BACKUP_PHASES.failed.title : BACKUP;
        const reason = isPlain ? plain : BACKUP_REASONS[row.reason].title;

        return row.title ?? locale().render(reason);
    };

    return <>{title()}</>;
}
