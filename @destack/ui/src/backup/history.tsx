import { principal } from "@destack/access";
import type { JsonCondition } from "@destack/db";
import {
    Backup,
    backup,
    BACKUP_INCOMPLETE,
    installation,
    RESTORED_CONDITION,
} from "@destack/installation/object";
import { argument, BYTES, type Message, t } from "@destack/locale";
import { Revision, type RevisionAct, revision, REVISION_TIMELINE } from "@destack/object";
import { isSameList, present } from "@destack/schema";
import { Setting, SETTING_KIND } from "@destack/setting";
import { setting } from "@destack/setting/object";
import * as style from "@destack/style";
import { ObjectTypeReference } from "@destack/sync";
import { color, radius, space, swatch, weight } from "@destack/theme/tokens.stylex";
import {
    type Accessor,
    createContext,
    createMemo,
    type JSX,
    type LinkAttributes,
    LayoutCatalog,
    LayoutQuery,
    omit,
    Show,
    useClient,
    useContext,
    useLocale,
    untrack,
    useObject,
    usePackages,
    useQuery,
    useObjectRelations,
    useSelection,
    useView,
} from "@destack/view";
import { SubjectAvatar } from "../avatar/index.ts";
import { Button } from "../button/index.ts";
import { Icon } from "../icon/index.ts";
import { ObjectFilter } from "../object-filter/index.ts";
import type { ActivitySessionRow } from "../activity/index.ts";
import {
    ObjectListItem,
    ObjectListItemIcon,
    type ObjectListItemProperties,
    ObjectListItemTitle,
} from "../object-list/index.ts";
import {
    RevisionChart,
    RevisionLayout,
    revisionStyles,
    RevisionTime,
    RevisionUndo,
    RevisionWord,
    RevisionMark,
    type RevisionMarkProperties,
} from "../revision/index.ts";
import { type BackupItem, useDayTime, useRestoring } from "./backups.ts";
import { type InstallationItem, useInstallations } from "../installation/index.ts";
import { BackupContents } from "./contents.tsx";
import { BackupState, BackupTitle } from "./list.tsx";
import { BackupUndoButton } from "./restore.tsx";

/** The type of the backups. */
const { packageId, type } = backup.typeReference;

/** The words for how a restore stands. */
const RESTORE_WORDS = {
    running: { message: t.context("label")`Restoring` },
    failed: { message: t.context("label")`Failed`, tone: "negative" },
    partial: { message: t.context("label")`Incomplete`, tone: "negative" },
    undone: { message: t.context("label")`Undone` },
    imported: { message: t.context("label")`Imported`, tone: "positive" },
    restored: { message: t.context("label")`Restored`, tone: "positive" },
} as const satisfies Readonly<
    Record<string, { readonly message: Message; readonly tone?: "negative" | "positive" }>
>;

/** The title of a backup's line, by its time. */
const LINE = t.context("title")`Backup, ${argument("time")}`;

/** The backups, which are no changes of the space. */
const BACKUPS = { kind: "create", parent: { packageId, type } } as const;

/** The space's own updates of an installation without an earlier version. */
const DEPLOYMENTS = {
    kind: "update",
    caller: { type: principal.space.name },
    parent: installation.typeReference,
    "fields.desired.before.id": { isNull: true },
} as const;

/** The changes of the space, without the backups and deployments. */
const CHANGES = { ...REVISION_TIMELINE, NOT: { OR: [BACKUPS, DEPLOYMENTS] } } as const;

/** The action that restores a backup. */
const restoreBackup = backup.action("restore");

/** The styles of the rows of restores and backups. */
const styles = style.create({
    selected: { backgroundColor: color.selected },
    failed: { color: swatch.destructiveText },
    schedule: { flexShrink: 0, color: color.mutedForeground },
    // stand out from the changes around it
    card: {
        height: "auto",
        paddingBlock: space[3],
        borderBlockWidth: space[1],
        borderBlockStyle: "solid",
        borderBlockColor: "transparent",
        borderRadius: `${radius[3]} / calc(${radius[3]} + ${space[1]})`,
        backgroundColor: color.muted,
        backgroundClip: "padding-box",
    },
    // write the contents below the title
    words: { flexGrow: 1, minWidth: 0, display: "grid", gap: space[1] },
    title: { fontWeight: weight.medium },
    contents: {
        display: "flex",
        columnGap: space[4],
        minWidth: 0,
        color: color.mutedForeground,
        whiteSpace: "nowrap",
    },
    // raise the button above the row's press area
    above: { position: "relative", zIndex: 1, flexShrink: 0 },
    // cover the row, so a press anywhere on it selects the backup
    press: {
        all: "unset",
        "::after": { content: "''", position: "absolute", inset: 0 },
    },
});

/** The history of a space, which its parts read. */
interface BackupHistoryState {
    /** The changes, as the person filters them. */
    readonly query: LayoutQuery<ActivitySessionRow>;
    /** The backups, the latest first. */
    readonly backups: Accessor<readonly BackupItem[]>;
    /** Report whether a backup is the selected object of the page. */
    readonly isSelected: (id: string) => boolean;
    /** Select a backup alone, or clear the selection at a second press. */
    readonly select: (id: string) => void;
}

/** The history around a part. */
const BackupHistoryContext = createContext<BackupHistoryState | null>(null);

/** Read the history around a part. */
export function useBackupHistory(): BackupHistoryState {
    return present(useContext(BackupHistoryContext), "a backup history around the part");
}

/** Follow the history of a space, as a person filters it, for the parts inside. */
export function BackupHistory(properties: {
    /** The parts. */
    readonly children: JSX.Element;
}): JSX.Element {
    // list the complete backups and the latest one
    const client = useClient({ backup, revision });
    const backups = useQuery(() => client.backup.findMany({ orderBy: { createdAt: "desc" } }));
    const listed = createMemo(
        () =>
            backups()
                .filter(({ reason }) => reason !== "restore")
                .filter(({ copiedAt }, index) => index === 0 || copiedAt !== null)
                .map(({ id }) => id),
        {
            equals: isSameList,
        },
    );

    // read the changes
    const query: LayoutQuery<ActivitySessionRow> = new LayoutQuery(client.revision, {
        catalog: new LayoutCatalog(revision),
        within: CHANGES,
        get beside() {
            // list the backups between them, unless a filter selects some changes of a day
            const { parent, kind } = BACKUPS;

            return isPeriod(query.filter())
                ? { kind, parent: { ...parent, id: { in: [...listed()] } } }
                : undefined;
        },
    });

    // select a backup as the page's object, which its inspector shows
    const view = useView();
    const selection = useSelection();
    const isSelected = (id: string) =>
        selection
            .items()
            .some(
                (item) => ObjectTypeReference.isSame(item, backup.typeReference) && item.id === id,
            );
    const select = (id: string) => {
        const reference = backup.reference(view().space, backup.identifier(id));
        selection.select(untrack(() => isSelected(id)) ? [] : [reference]);
    };
    const state = { query, backups, isSelected, select };

    // filter by the fields of a change
    const relations = useObjectRelations(() => revision);

    return (
        <BackupHistoryContext value={state}>
            <ObjectFilter
                filters={revision.filters({}, relations())}
                value={query.filter()}
                onValueChange={(value) => query.setFilter(value)}
            >
                {properties.children}
            </ObjectFilter>
        </BackupHistoryContext>
    );
}

/** Render the number of changes of each day. */
export function BackupHistoryDays(): JSX.Element {
    const { query } = useBackupHistory();

    return <RevisionChart query={query} within={CHANGES} />;
}

/** Report whether a filter selects nothing but a period, as an empty one does. */
function isPeriod(filter: JsonCondition): boolean {
    return Object.entries(filter).every(
        ([name, value]) =>
            name === "endedAt" ||
            (name === "AND" &&
                [value].flat().every((each) => typeof each === "object" && isPeriod(each))),
    );
}

/** Render the changes of the history, whose restores and imports are one change each. */
export function BackupHistoryList(properties: {
    /** Link to the page of a backup. */
    readonly link: (row: BackupItem) => LinkAttributes;
}): JSX.Element {
    // read the backups and the apps of the space
    const { query, backups, isSelected, select } = useBackupHistory();
    const isRestoring = useRestoring();
    const installations = useInstallations();

    return (
        <RevisionLayout
            query={query}
            act={actOf}
            installation={({ parent }) => installations().get(parent.packageId)}
            mark={markOf}
            title={(row) => (setting.isTypeOf(row.parent) ? <SettingTitle row={row} /> : undefined)}
            row={(item) => {
                // write a backup and a restore, and leave another change to its own row
                const { parent, kind } = item.item;
                if (!backup.isTypeOf(parent)) {
                    return undefined;
                } else if (kind === "create") {
                    return (
                        <Show when={backups().find(({ id }) => id === parent.id)}>
                            {(row) => (
                                <BackupLine
                                    {...item}
                                    row={row()}
                                    installations={installations()}
                                    link={properties.link(row())}
                                    isMarked={isSelected(parent.id)}
                                    onSelect={() => select(parent.id)}
                                />
                            )}
                        </Show>
                    );
                } else {
                    return <RestoreItem {...item} backups={backups} />;
                }
            }}
            isReadOnly={isRestoring()}
        />
    );
}

/** Read the emblem of a changed installation or setting. */
function markOf({ parent }: ActivitySessionRow): RevisionMarkProperties | undefined {
    if (installation.isTypeOf(parent)) {
        return { icon: "package", color: "yellow" };
    } else if (setting.isTypeOf(parent)) {
        return { icon: "settings", color: "gray" };
    } else {
        return undefined;
    }
}

/** Read what a change did, absent for a backup, whose row stays on its own. */
function actOf(row: ActivitySessionRow): RevisionAct | undefined {
    const act = Revision.act(row);

    // write the first value of a setting as an edit
    if (setting.isTypeOf(row.parent)) {
        return act === "created" ? "edited" : act;
    } else {
        return backup.isTypeOf(row.parent) ? undefined : act;
    }
}

/** Render the title of a changed setting, as its package declares it. */
function SettingTitle(properties: {
    /** The change. */
    readonly row: ActivitySessionRow;
}): JSX.Element {
    // read the setting that the value is of
    const locale = useLocale();
    const packages = usePackages();
    const value = useObject(() => ({
        ...properties.row.parent,
        scope: properties.row.scope,
    }));
    const title = createMemo(() => {
        // find its latest declaration
        const row = value()?.row;
        const declared = packages().flatMap((each) => each.declarations(SETTING_KIND) ?? []);
        const settings = Setting.newest(declared.map((each) => Setting.of(each.description)));
        const found = settings.find(
            (each) => each.package.id === row?.["packageId"] && each.name === row["name"],
        );

        return found && locale().render(found.definition.title);
    });

    return <>{title()}</>;
}

/** Render a backup between the changes before and after it, which a press selects. */
function BackupLine(
    properties: ObjectListItemProperties<ActivitySessionRow> & {
        /** The backup. */
        readonly row: BackupItem;
        /** The installations of the space by package. */
        readonly installations: ReadonlyMap<string, InstallationItem>;
        /** The link to the backup's page. */
        readonly link: LinkAttributes;
        /** Whether the backup is selected. */
        readonly isMarked: boolean;
        /** Select the backup. */
        readonly onSelect: () => void;
    },
): JSX.Element {
    const locale = useLocale();
    const isFailed = () => Backup.isFailed(properties.row);

    return (
        <ObjectListItem
            {...omit(properties, "row", "installations", "link", "isMarked", "onSelect")}
            xstyle={[styles.card, properties.isMarked && styles.selected]}
        >
            <ObjectListItemIcon xstyle={revisionStyles.mark}>
                <RevisionMark icon="archive" color={isFailed() ? "red" : "cyan"} />
            </ObjectListItemIcon>
            <span {...style.attrs(styles.words)}>
                <ObjectListItemTitle xstyle={styles.title}>
                    <button
                        type="button"
                        aria-pressed={properties.isMarked ? "true" : "false"}
                        onClick={() => properties.onSelect()}
                        {...style.attrs(styles.press)}
                    >
                        <BackupTitle row={properties.row} />
                    </button>
                </ObjectListItemTitle>

                {/* Size and contents */}
                <span {...style.attrs(styles.contents, isFailed() && styles.failed)}>
                    <BackupState row={properties.row}>
                        <Show when={properties.row.size}>
                            {(size) => <span>{locale().number(size(), BYTES)}</span>}
                        </Show>
                        <BackupContents
                            row={properties.row}
                            installations={properties.installations}
                        />
                    </BackupState>
                </span>
            </span>
            <Show when={properties.row.copiedAt !== null}>
                <span {...style.attrs(styles.above)}>
                    <Button
                        size="sm"
                        variant="outline"
                        render={(attributes) => <a {...attributes} {...properties.link} />}
                    >
                        {locale().render(present(restoreBackup.title, "a title"))}
                    </Button>
                </span>
            </Show>

            {/* Person or schedule */}
            <Show
                when={properties.row.reason === "schedule"}
                fallback={<SubjectAvatar subject={properties.item.caller} size="xs" />}
            >
                <Icon icon="clock" xstyle={styles.schedule} />
            </Show>
            <RevisionTime row={properties.item} />
        </ObjectListItem>
    );
}

/** Render a restore or an import in the history: who made it, how far it is, and its undo. */
function RestoreItem(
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

    // find the step of the last one while it is under way, and its failure
    const last = () => copies().at(-1);
    const step = () => {
        const running = find(last()?.undoes?.id)?.restore;

        return running?.requestId === last()?.requestId ? running?.step : undefined;
    };

    // report it as undone after an undo, and as restored after another
    const isUndone = () => copies().length % 2 === 0;
    const state = (): keyof typeof RESTORE_WORDS => {
        const condition = last()?.conditions[RESTORED_CONDITION];
        if (step() !== undefined) {
            return "running";
        } else if (condition?.status === "false") {
            return condition.reason === BACKUP_INCOMPLETE ? "partial" : "failed";
        } else if (isUndone()) {
            return "undone";
        } else {
            return restored()?.reason === "import" ? "imported" : "restored";
        }
    };
    const word = (): { readonly message: Message; readonly tone?: "negative" | "positive" } =>
        RESTORE_WORDS[state()];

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

    // call the backup by its title, else by its time
    const title = () => {
        const row = restored();
        if (row === undefined) {
            return locale().render(t.context("title")`Backup`);
        }

        return row.title ?? locale().render(LINE, { time: write(row.createdAt) });
    };

    return (
        <ObjectListItem {...omit(properties, "backups")} xstyle={revisionStyles.row}>
            <ObjectListItemIcon xstyle={revisionStyles.mark}>
                <RevisionMark icon="archive" color="green" />
            </ObjectListItemIcon>
            <ObjectListItemTitle>{title()}</ObjectListItemTitle>
            <RevisionWord tone={word().tone}>{locale().render(word().message)}</RevisionWord>
            <Show when={undoable()}>
                {(row) => (
                    <RevisionUndo isLasting>
                        <BackupUndoButton row={row()} isRedo={isUndone()} isIconOnly />
                    </RevisionUndo>
                )}
            </Show>
            <SubjectAvatar subject={properties.item.caller} size="xs" />
            <RevisionTime row={properties.item} />
        </ObjectListItem>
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
