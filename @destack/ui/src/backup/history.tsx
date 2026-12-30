import {
    backup,
    BACKUP_INCOMPLETE,
    BACKUP_PHASES,
    BACKUP_STEP_TITLES,
    RESTORED_CONDITION,
} from "@destack/installation/object";
import { argument, type Localization, t } from "@destack/locale";
import { revision, REVISION_TIMELINE } from "@destack/object";
import * as style from "@destack/style";
import { media } from "@destack/style/media.stylex";
import type { Subject } from "@destack/sync";
import { space, swatch } from "@destack/theme/tokens.stylex";
import {
    type Accessor,
    createMemo,
    type JSX,
    LayoutCatalog,
    LayoutQuery,
    omit,
    Show,
    useClient,
    useLocale,
} from "@destack/view";
import { useSubjectTitle } from "../avatar/index.ts";
import { AsyncBoundary } from "../boundary/index.ts";
import { Icon } from "../icon/index.ts";
import { Hint } from "../tooltip/index.ts";
import type { ActivitySessionRow } from "../activity/index.ts";
import {
    ObjectListItem,
    ObjectListItemAvatar,
    ObjectListItemByline,
    ObjectListItemContent,
    ObjectListItemControl,
    ObjectListItemLast,
    type ObjectListItemProperties,
    ObjectListItemSubtitle,
    ObjectListItemTitle,
} from "../object-list/index.ts";
import { RevisionLayout, RevisionUndo } from "../revision/index.ts";
import { type BackupItem, RESTORE_STEPS, useBackups, useDayTime, useRestoring } from "./backups.ts";
import { BackupUndoButton } from "./restore.tsx";

/** The type of the backups. */
const { packageId, type } = backup.typeReference;

/** The timeline of a space without its backups, which change nothing. */
const TIMELINE = {
    ...REVISION_TIMELINE,
    NOT: { kind: "create", parent: { packageId, type } },
} as const;

/** The width of a person's name, two words of 7 characters 7 pixels wide. */
const CALLER = "6.5rem";

/** The width of a list whose rows stack their values below the title. */
const STACKED = "@container object-list (width <= 28rem)";

/** The title that a person gave a backup, inside of a sentence. */
const QUOTED = t`“${argument("title")}”`;

/** What the history calls a restore, by the title of its backup or by its time. */
const RESTORED = {
    titled: t.context("title")`Restored ${argument("title")}`,
    dated: t.context("title")`Restored the backup from ${argument("title")}`,
} as const;

/** What the history calls a restore under way, by the title of its backup or by its time. */
const RESTORING = {
    titled: t.context("title")`Restoring ${argument("title")}`,
    dated: t.context("title")`Restoring the backup from ${argument("title")}`,
} as const;

/** What the history calls a restore that somebody undid. */
const UNDONE = t.context("label")`Undone`;

/** The styles of a restore's row. */
const styles = style.create({
    // leave the room to the restore
    caller: { maxWidth: { default: CALLER, [STACKED]: "none" } },
    // read the icon and the title as one
    title: { display: "flex", alignItems: "center", gap: space[2], minWidth: 0 },
    failed: { color: swatch.destructiveTintText },
    // show the undo under a finger too, before the time
    undo: {
        display: "inline-flex",
        position: { default: "static", [media.hover]: "absolute" },
        opacity: {
            default: 1,
            [media.hover]: {
                default: 1,
                ":is([role=row]:not(:hover):not(:focus-within) *)": 0,
            },
        },
    },
    // end a long title in an ellipsis
    words: { minWidth: 0, overflow: "hidden", textOverflow: "ellipsis" },
});

/** Render the history of a space, whose restores and imports are one change each. */
export function BackupHistory(): JSX.Element {
    // read the changes, and the backups once for all rows
    const client = useClient({ revision });
    const query = new LayoutQuery(client.revision, {
        catalog: new LayoutCatalog(revision),
        within: TIMELINE,
    });
    const backups = useBackups();
    const isRestoring = useRestoring();

    return (
        <RevisionLayout
            query={query}
            row={(item) =>
                item.item.parent.packageId === packageId && item.item.parent.type === type ? (
                    <RestoreRow {...item} backups={backups} />
                ) : undefined
            }
            isReadOnly={isRestoring()}
        />
    );
}

/** Render a restore or an import in the history: who made it, how far it is, and its undo. */
function RestoreRow(
    properties: ObjectListItemProperties<ActivitySessionRow> & {
        /** The backups of the space, the latest first. */
        readonly backups: Accessor<readonly BackupItem[]>;
    },
): JSX.Element {
    // find the copy made before the restore, and the backup restored
    const locale = useLocale();
    const write = useDayTime();
    const find = (id: string | undefined) => properties.backups().find((row) => row.id === id);
    const copies = () => copiesOf(properties.backups(), properties.item.parent.id);
    const restored = createMemo(() => find(copies()[0]?.undoes?.id));
    const value = (name: string) => ({
        object: revision,
        row: properties.item,
        name,
        properties: {},
    });

    // find the step of the last one while it is under way, and its failure
    const last = () => copies().at(-1);
    const step = () => {
        const running = find(last()?.undoes?.id)?.restore;

        return running?.requestId === last()?.requestId ? running?.step : undefined;
    };
    const failure = () => {
        const condition = last()?.conditions[RESTORED_CONDITION];

        return condition?.status === "false"
            ? BACKUP_PHASES[condition.reason === BACKUP_INCOMPLETE ? "partial" : "restoreFailed"]
            : undefined;
    };

    // report it as undone after an undo, and as restored after another
    const isUndone = () => copies().length % 2 === 0;
    const state = () => {
        // write the step, else how it ended
        const running = step();
        const failed = failure();
        if (running !== undefined) {
            return progressOf(running, locale());
        } else if (failed !== undefined) {
            return locale().render(failed.title);
        } else {
            return undefined;
        }
    };
    const undo = () => (state() === undefined && isUndone() ? last() : undefined);

    // offer the undo of the last restore alone, as an earlier one would lose later changes
    const undoable = () => {
        const latest = properties.backups().find(({ reason }) => reason === "restore");

        return latest !== undefined &&
            latest.id === last()?.id &&
            latest.copiedAt !== null &&
            !step()
            ? latest
            : undefined;
    };

    // write what the restore did
    const title = () => {
        // call the backup by its title, else by its time
        const row = restored();
        if (row === undefined) {
            return locale().render(t.context("title")`Restored a backup`);
        }
        const isTitled = row.title !== null;
        const values = {
            title: isTitled ? locale().render(QUOTED, { title: row.title }) : write(row.createdAt),
        };

        // write the restore under way, an import, or a restore
        if (step() !== undefined && copies().length === 1) {
            return locale().render(isTitled ? RESTORING.titled : RESTORING.dated, values);
        } else if (row.reason === "import") {
            return locale().render(t.context("title")`Imported ${argument("title")}`, values);
        } else {
            return locale().render(isTitled ? RESTORED.titled : RESTORED.dated, values);
        }
    };

    return (
        <ObjectListItem {...omit(properties, "backups")}>
            <ObjectListItemControl />
            <ObjectListItemAvatar {...value("caller")} />
            <ObjectListItemContent>
                <ObjectListItemByline {...value("caller")} xstyle={styles.caller} />
                <ObjectListItemTitle xstyle={[styles.title, failure() && styles.failed]}>
                    <Icon icon={restored()?.reason === "import" ? "upload" : "history"} />
                    <span {...style.attrs(styles.words)}>{title()}</span>
                </ObjectListItemTitle>
                <Show when={state()}>
                    {(shown) => (
                        <ObjectListItemSubtitle>
                            {locale().capitalize(shown())}
                        </ObjectListItemSubtitle>
                    )}
                </Show>
                <Show when={undo()}>
                    {(copy) => (
                        <ObjectListItemSubtitle>
                            <AsyncBoundary fallback={locale().render(UNDONE)}>
                                <Show when={copy().createdBy} fallback={locale().render(UNDONE)}>
                                    {(subject) => (
                                        <UndoneLabel subject={subject()} time={copy().createdAt} />
                                    )}
                                </Show>
                            </AsyncBoundary>
                        </ObjectListItemSubtitle>
                    )}
                </Show>
                <Show when={undoable()}>
                    {(row) => (
                        <RevisionUndo xstyle={styles.undo}>
                            <BackupUndoButton row={row()} isRedo={isUndone()} isIconOnly />
                        </RevisionUndo>
                    )}
                </Show>
                <ObjectListItemLast {...value("endedAt")} />
            </ObjectListItemContent>
        </ObjectListItem>
    );
}

/** Render that a restore is undone, with who undid it and when in a hint. */
function UndoneLabel(properties: {
    /** The person. */
    readonly subject: Subject;
    /** When, in Unix milliseconds. */
    readonly time: number;
}): JSX.Element {
    // wait for the person's name
    const locale = useLocale();
    const write = useDayTime();
    const person = useSubjectTitle(() => properties.subject);

    return (
        <Show when={person()} fallback={locale().render(UNDONE)}>
            {(name) => (
                <Hint text={`${name()}, ${write(properties.time)}`}>
                    {(hint) => <span {...hint}>{locale().render(UNDONE)}</span>}
                </Hint>
            )}
        </Show>
    );
}

/** List the copy made before a restore, then those of the undos and redos right after it. */
function copiesOf(rows: readonly BackupItem[], id: string): readonly BackupItem[] {
    // read the copies from the restore on, the earliest first
    const copies = rows.filter(({ reason }) => reason === "restore").toReversed();
    const start = copies.findIndex((row) => row.id === id);
    const [first, ...later] = start === -1 ? [] : copies.slice(start);
    if (first === undefined) {
        return [];
    }

    // add each that undoes the one before it
    const chain = [first];
    for (const copy of later) {
        if (copy.undoes?.id !== chain.at(-1)?.id) {
            break;
        }
        chain.push(copy);
    }

    return chain;
}

/** Write the step of a restore and its place, such as "writing, 2 of 3". */
function progressOf(step: keyof typeof BACKUP_STEP_TITLES, locale: Localization): string {
    // write the place among the steps of a restore that does not fail
    const title = locale.render(BACKUP_STEP_TITLES[step]);
    const values = { place: RESTORE_STEPS.indexOf(step) + 1, count: RESTORE_STEPS.length };
    const place = t.context("label")`${argument("place")} of ${argument("count")}`;

    return values.place === 0 ? title : `${title}, ${locale.render(place, values)}`;
}
