import type { JsonCondition } from "@destack/db";
import {
    backup,
    BACKUP_INCOMPLETE,
    installation,
    RESTORED_CONDITION,
} from "@destack/installation/object";
import { argument, type Message, t } from "@destack/locale";
import { Revision, type RevisionAct, revision, REVISION_TIMELINE } from "@destack/object";
import { present } from "@destack/schema";
import { Setting, SETTING_KIND } from "@destack/setting";
import { setting } from "@destack/setting/object";
import * as style from "@destack/style";
import { ObjectTypeReference } from "@destack/sync";
import { text } from "@destack/theme/text";
import { color, weight } from "@destack/theme/tokens.stylex";
import {
    type Accessor,
    createContext,
    createMemo,
    type JSX,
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
import { Icon } from "../icon/index.ts";
import { ObjectFilter, ObjectFilterDays } from "../object-filter/index.ts";
import type { ActivitySessionRow } from "../activity/index.ts";
import {
    ObjectListItem,
    ObjectListItemIcon,
    type ObjectListItemProperties,
    ObjectListItemTitle,
} from "../object-list/index.ts";
import {
    RevisionCaller,
    RevisionLayout,
    RevisionItem,
    RevisionTime,
    RevisionUndo,
    RevisionWord,
} from "../revision/index.ts";
import { type BackupItem, isListed, useDayTime, useRestoring } from "./backups.ts";
import { BackupUndoButton } from "./restore.tsx";

/** The type of the backups. */
const { packageId, type } = backup.typeReference;

/** The words for what a change did to an installation, as its actions say them. */
const INSTALLATION_ACTS: { readonly [Act in RevisionAct]?: Message } = {
    created: t.context("label")`Added`,
    deleted: t.context("label")`Removed`,
};

/** The word for another version of an installation. */
const UPDATED = t.context("label")`Updated`;

/** The word for a value of a setting, its first one too. */
const EDITED = t.context("label")`Edited`;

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

/** The changes that delete an object, by the time they set. */
const REMOVAL = {
    where: { "fields.deletedAt.after": { isNotNull: true } },
    title: t.context("label")`deleted`,
} as const;

/** The height of a backup's line, lower than a change's row. */
const LINE_HEIGHT = "1.75rem";

/** The styles of the rows of restores and backups. */
const styles = style.create({
    // write a backup between the changes, as quiet as a time
    line: { minHeight: LINE_HEIGHT, paddingBlock: 0, color: color.mutedForeground },
    label: { color: "inherit", fontWeight: weight.regular },
    selected: { color: color.foreground, fontWeight: weight.medium },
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
    // read the changes, whose counts leave out the backups
    const client = useClient({ backup, revision });
    const backups = useQuery(() => client.backup.findMany({ orderBy: { createdAt: "desc" } }));
    const listed = createMemo(() => backups().flatMap((row) => (isListed(row) ? [row.id] : [])), {
        equals: (one, other) => one.join() === other.join(),
    });
    const query: LayoutQuery<ActivitySessionRow> = new LayoutQuery(client.revision, {
        catalog: new LayoutCatalog(revision),
        within: { ...REVISION_TIMELINE, NOT: BACKUPS },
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

/** Report whether a filter selects nothing but a period, as an empty one does. */
function isPeriod(filter: JsonCondition): boolean {
    return Object.entries(filter).every(
        ([name, value]) =>
            name === "endedAt" ||
            (name === "AND" &&
                [value].flat().every((each) => typeof each === "object" && isPeriod(each))),
    );
}

/** Render the latest days of the history, the deletions in red and the backups marked. */
export function BackupHistoryDays(): JSX.Element {
    const { query, backups } = useBackupHistory();
    const marks = createMemo(
        () => backups().flatMap((row) => (isListed(row) ? [row.createdAt] : [])),
        { equals: (one, other) => one.join() === other.join() },
    );

    return (
        <ObjectFilterDays
            object={revision}
            field="endedAt"
            count={(starts, filter) => query.countBy("endedAt", starts, filter)}
            removal={REMOVAL}
            marks={marks()}
        />
    );
}

/** Render the changes of the history, whose restores and imports are one change each. */
export function BackupHistoryList(): JSX.Element {
    const { query, backups, isSelected, select } = useBackupHistory();
    const isRestoring = useRestoring();

    return (
        <RevisionLayout
            query={query}
            row={(item) => {
                // write an installation in its words, and a setting by its title
                const { parent, kind } = item.item;
                if (installation.isTypeOf(parent)) {
                    return <RevisionItem {...item} act={installationAct(item.item)} />;
                } else if (setting.isTypeOf(parent)) {
                    return <SettingItem {...item} />;
                }
                // write a backup and a restore, and leave another change to its own row
                else if (!backup.isTypeOf(parent)) {
                    return undefined;
                } else if (kind === "create") {
                    return (
                        <BackupLine
                            {...item}
                            isMarked={isSelected(parent.id)}
                            onSelect={() => select(parent.id)}
                        />
                    );
                } else {
                    return <RestoreItem {...item} backups={backups} />;
                }
            }}
            isReadOnly={isRestoring()}
        />
    );
}

/** Read the word for what a change did to an installation, absent for the common one. */
function installationAct(row: ActivitySessionRow): Message | undefined {
    const act = Revision.act(row);
    const isUpdate = act === "edited" && row.fields["desired"] !== undefined;

    return isUpdate ? UPDATED : INSTALLATION_ACTS[act];
}

/** Render a change of a setting by the title its package declares. */
function SettingItem(properties: ObjectListItemProperties<ActivitySessionRow>): JSX.Element {
    // read the setting that the value is of
    const locale = useLocale();
    const packages = usePackages();
    const value = useObject(() => ({
        ...properties.item.parent,
        scope: properties.item.scope,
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

    // write its first value as an edit
    const act = () => (properties.item.kind === "create" ? EDITED : undefined);

    return <RevisionItem {...properties} heading={title()} act={act()} />;
}

/** Render a backup between the changes before and after it, which a press selects. */
function BackupLine(
    properties: ObjectListItemProperties<ActivitySessionRow> & {
        /** Whether its backup is the selected one. */
        readonly isMarked: boolean;
        /** Select its backup. */
        readonly onSelect: () => void;
    },
): JSX.Element {
    const locale = useLocale();
    const time = () => locale().date(properties.item.endedAt, { timeStyle: "short" });

    return (
        <ObjectListItem
            {...omit(properties, "isMarked", "onSelect")}
            xstyle={[text.xs, styles.line]}
        >
            <ObjectListItemIcon>
                <Icon icon="database-backup" size="xs" />
            </ObjectListItemIcon>
            <ObjectListItemTitle
                xstyle={[text.xs, styles.label, properties.isMarked && styles.selected]}
            >
                <button
                    type="button"
                    aria-pressed={properties.isMarked ? "true" : "false"}
                    onClick={() => properties.onSelect()}
                    {...style.attrs(styles.press)}
                >
                    {locale().render(LINE, { time: time() })}
                </button>
            </ObjectListItemTitle>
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
        <ObjectListItem {...omit(properties, "backups")}>
            <ObjectListItemIcon>
                <Icon icon={restored()?.reason === "import" ? "upload" : "history"} />
            </ObjectListItemIcon>
            <ObjectListItemTitle>{title()}</ObjectListItemTitle>
            <Show when={undoable()}>
                {(row) => (
                    <RevisionUndo isLasting>
                        <BackupUndoButton row={row()} isRedo={isUndone()} isIconOnly />
                    </RevisionUndo>
                )}
            </Show>
            <RevisionWord tone={word().tone}>{locale().render(word().message)}</RevisionWord>
            <RevisionCaller row={properties.item} />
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
