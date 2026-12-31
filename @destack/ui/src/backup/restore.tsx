import { principal } from "@destack/access";
import { agent, user } from "@destack/account/object";
import { Backup, backup, BackupComparison } from "@destack/installation/object";
import { t } from "@destack/locale";
import { present } from "@destack/schema";
import * as style from "@destack/style";
import { Scope } from "@destack/sync";
import { text } from "@destack/theme/text";
import { space, weight } from "@destack/theme/tokens.stylex";
import {
    type Accessor,
    type ActionChange,
    createEffect,
    createMemo,
    createSignal,
    For,
    type JSX,
    Show,
    useActions,
    useClient,
    useLocale,
    useQuery,
} from "@destack/view";
import { ObjectAvatar, ObjectTitle } from "../avatar/index.ts";
import { AsyncBoundary } from "../boundary/index.ts";
import { Button } from "../button/index.ts";
import { Icon } from "../icon/index.ts";
import { Item } from "../item/index.ts";
import { SkeletonText } from "../skeleton/index.ts";
import { useToast } from "../toast/index.ts";
import { Hint } from "../tooltip/index.ts";
import { type BackupItem, copyOf, useRestoring } from "./backups.ts";
import { BackupChanges, BackupPackages, BackupSign } from "./changes.tsx";
import { BackupUnchanged, useBackupChanges } from "./contents.tsx";

/** The action that makes a space equal to a backup. */
const restoreBackup = backup.action("restore");

/** The label of the button that undoes a restore. */
const UNDO = t.context("action")`Undo`;

/** The label of the button that undoes the undo of a restore. */
const REDO = t.context("action")`Redo`;

/** The failure of a restore that does not start. */
const RESTORE_CHANGE: ActionChange = {
    key: "backup.restore",
    message: () => t`Could not restore the backup`,
};

/** The kind of a group that gets access. */
const GROUP = t.context("label")`Group`;

/** The kind of a contact that gets access. */
const CONTACT = t.context("label")`Contact`;

/** The styles of who gets access. */
const styles = style.create({
    people: { display: "grid" },
    label: { margin: 0, paddingBlock: space[1], fontWeight: weight.medium },
    person: { paddingInline: 0, paddingBlock: space[1] },
});

/** Compare a backup with the space, again after each restore, absent while it is not copied. */
export function useBackupComparison(
    row: Accessor<BackupItem>,
): Accessor<BackupComparison | undefined> {
    // compare it while no restore runs
    const client = useClient({ backup });
    const id = createMemo(() => row().id);
    const isRestoring = useRestoring();
    const isCompared = createMemo(() => Backup.phase(row()) === "copied" && !isRestoring());

    return createMemo(async () =>
        isCompared() ? await client.backup.compare({ id: id() }) : undefined,
    );
}

/** Show a toast that offers to undo the restore that a page showed, once it ends. */
export function useRestoreToast(row: Accessor<BackupItem>): void {
    // compare the phase with the one before
    const locale = useLocale();
    const toaster = useToast();
    const client = useClient({ backup });
    const rows = useQuery(() =>
        client.backup.findMany({ where: { reason: "restore" }, orderBy: { createdAt: "desc" } }),
    );
    const { run } = useRestore();
    createEffect(
        () => ({
            phase: Backup.phase(row()),
            copy: copyOf(rows(), row()),
            title: locale().render(t.context("title")`Restored`),
        }),
        ({ phase, copy, title }, previous) => {
            if (previous?.phase === "restoring" && phase === "copied" && copy !== undefined) {
                toaster.success(title, {
                    id: RESTORE_CHANGE.key,
                    action: { label: UNDO, onClick: () => run(copy) },
                });
            }
        },
    );
}

/** Restore a backup, and show why it does not start. */
function useRestore(): {
    readonly isStarting: Accessor<boolean>;
    readonly run: (row: Pick<Backup, "id">) => Promise<void>;
} {
    // report a start under way
    const actions = useActions();
    const client = useClient({ backup });
    const [isStarting, setStarting] = createSignal(false);
    const run = async ({ id }: Pick<Backup, "id">) => {
        setStarting(true);
        try {
            await client.backup.restore({ id });
        } catch (error) {
            actions.fail(RESTORE_CHANGE, error);
        } finally {
            setStarting(false);
        }
    };

    return { isStarting, run };
}

/** Render the button that restores a backup, off while its restore changes nothing. */
export function BackupRestoreButton(properties: {
    /** The backup. */
    readonly row: Pick<Backup, "id" | "copiedAt" | "restore" | "conditions">;
    /** What its restore changes, absent until compared. */
    readonly comparison: BackupComparison | undefined;
}): JSX.Element {
    // restore it at once, as an undo follows it
    const locale = useLocale();
    const { isStarting, run } = useRestore();
    const isRunning = () => isStarting() || Backup.phase(properties.row) === "restoring";
    const isUnchanged = () => {
        const { comparison } = properties;

        return comparison !== undefined && BackupComparison.isEmpty(comparison);
    };
    const render = (isDisabled: () => boolean) => (
        <Button
            size="sm"
            loading={isRunning()}
            disabled={properties.row.copiedAt === null || isDisabled()}
            onClick={() => void run(properties.row)}
        >
            <Icon icon="history" />
            {locale().render(present(restoreBackup.title, "a title"))}
        </Button>
    );

    return (
        <AsyncBoundary fallback={render(() => true)} failure={() => render(() => false)}>
            {render(isUnchanged)}
        </AsyncBoundary>
    );
}

/** Render the button that undoes a restore by the copy made before it. */
export function BackupUndoButton(properties: {
    /** The copy. */
    readonly row: Pick<Backup, "id">;
    /** Whether the restore was itself an undo. */
    readonly isRedo?: boolean;
    /** Whether it shows its icon alone. */
    readonly isIconOnly?: boolean;
}): JSX.Element {
    // label it, or write the label into the hint of an icon
    const locale = useLocale();
    const { isStarting, run } = useRestore();
    const label = () => locale().render(properties.isRedo === true ? REDO : UNDO);

    return (
        <Hint text={properties.isIconOnly === true ? label() : undefined}>
            {(hint) => (
                <Button
                    {...hint}
                    size="sm"
                    variant="ghost"
                    isIconOnly={properties.isIconOnly === true}
                    aria-label={label()}
                    loading={isStarting()}
                    onClick={() => void run(properties.row)}
                >
                    <Icon icon={properties.isRedo === true ? "redo-2" : "undo-2"} />
                    {properties.isIconOnly === true ? undefined : label()}
                </Button>
            )}
        </Hint>
    );
}

/** Render what a backup has and what its restore changes. */
export function BackupPreview(properties: {
    /** The backup. */
    readonly row: Pick<Backup, "contents">;
    /** What its restore changes, absent until compared. */
    readonly comparison: BackupComparison | undefined;
}): JSX.Element {
    const changes = useBackupChanges(() => properties.comparison);

    return (
        <AsyncBoundary fallback={<SkeletonText lines={3} />}>
            <BackupPackages changes={changes()} />
            <Show when={properties.comparison}>
                {(compared) => <BackupPeople comparison={compared()} />}
            </Show>
            <BackupChanges changes={changes()} />
            <BackupUnchanged row={properties.row} changes={changes()} />
        </AsyncBoundary>
    );
}

/** Render who gets access to objects again as rows of what a restore changes. */
function BackupPeople(properties: {
    /** The changes. */
    readonly comparison: BackupComparison;
}): JSX.Element {
    const locale = useLocale();

    return (
        <Show when={properties.comparison.people.length > 0}>
            <section data-slot="backup-people" {...style.attrs(text.sm, styles.people)}>
                <h2 {...style.attrs(text.sm, styles.label)}>
                    {locale().render(t.context("title")`Access`)}
                </h2>
                <For each={properties.comparison.people}>
                    {({ id, type }) => (
                        <Item size="xs" xstyle={styles.person}>
                            <BackupSign kind="added" />
                            <BackupPerson id={id} type={type} />
                        </Item>
                    )}
                </For>
            </section>
        </Show>
    );
}

/** Render a person or an agent with the picture and name, a group or a contact by its kind. */
function BackupPerson(properties: {
    /** The identifier. */
    readonly id: string;
    /** The type. */
    readonly type: string;
}): JSX.Element {
    // find an account of the universe
    const locale = useLocale();
    const found = () =>
        [user, agent].find(({ typeReference }) => typeReference.type === properties.type);
    const kind = () => (properties.type === principal.group.name ? GROUP : CONTACT);

    return (
        <Show when={found()} fallback={locale().render(kind())}>
            {(type) => {
                const reference = () => type().reference(Scope.universe.id, properties.id);

                return (
                    <>
                        <ObjectAvatar reference={reference()} size="xs" />
                        <ObjectTitle reference={reference()} />
                    </>
                );
            }}
        </Show>
    );
}
