import * as account from "@destack/account/object";
import { Backup, backup, type BackupPhase, READY_CONDITION } from "@destack/installation/object";
import { EXPORT_EXTENSION } from "@destack/installation/package";
import { argument, type Message, t } from "@destack/locale";
import * as style from "@destack/style";
import { space } from "@destack/theme/tokens.stylex";
import {
    type Accessor,
    type ActionChange,
    createEffect,
    createMemo,
    createSignal,
    type JSX,
    Match,
    Show,
    Switch,
    useActions,
    useClient,
    useLocale,
    useQuery,
    useView,
} from "@destack/view";
import { createFilePicker } from "@destack/view/primitives/upload";
import { ObjectAvatar } from "../avatar/index.ts";
import { AsyncBoundary } from "../boundary/index.ts";
import { Button } from "../button/index.ts";
import { PageDescription, PageHeader, PageIcon, PageTitle } from "../page/index.ts";
import { Progress, ProgressRange, ProgressTrack } from "../progress/index.ts";
import { SkeletonText } from "../skeleton/index.ts";
import { useToast } from "../toast/index.ts";
import { type BackupItem, copyOf, RESTORE_STEPS } from "./backups.ts";
import { ImportContents } from "./installations.tsx";
import { useBackupComparison } from "./restore.tsx";
import { failureOf } from "./status.tsx";
import { BackupUpload, NOT_IMPORTED } from "./upload.tsx";

/** What an import does by its phase, and what a failure means for the space. */
const PHASES: Readonly<
    Record<BackupPhase, { readonly title: Message; readonly description?: Message }>
> = {
    copying: { title: t.context("title")`Reading the file` },
    copied: { title: t.context("title")`Import waits for you` },
    copyFailed: { title: t.context("title")`Import failed`, description: NOT_IMPORTED },
    restoring: { title: t.context("title")`Importing` },
    partial: { title: t.context("title")`Imported in part` },
    restoreFailed: { title: t.context("title")`Import failed`, description: NOT_IMPORTED },
};

/** The title of an import into a space with objects. */
const INTO = t.context("title")`Import into “${argument("space")}”`;

/** The answer that imports a file. */
const IMPORT = t.context("action")`Import`;

/** The answer that repeats a failed import. */
const AGAIN = t.context("action")`Try again`;

/** The styles of an import. */
const styles = style.create({
    line: { margin: 0 },
    head: {
        display: "flex",
        flexWrap: "wrap",
        alignItems: "center",
        justifySelf: "stretch",
        justifyContent: "space-between",
        gap: space[4],
    },
    answers: { display: "flex", gap: space[2] },
});

/** The failure of an import that does not start. */
const IMPORT_CHANGE: ActionChange = {
    key: "backup.import",
    message: () => t`Could not import the file`,
};

/** Read the imported files of the space and the copies made before them, the latest first. */
function useImports(): Accessor<readonly BackupItem[]> {
    const client = useClient({ backup });

    return useQuery(() =>
        client.backup.findMany({
            where: { reason: { in: ["import", "restore"] } },
            orderBy: { createdAt: "desc" },
        }),
    );
}

/** Read the file that a space imports, until it is imported. */
export function useImport(): Accessor<BackupItem | undefined> {
    // read the last file, which replaces one that failed before it
    const rows = useImports();

    return createMemo(() => {
        const row = rows().find(({ reason }) => reason === "import");

        return row === undefined || isImported(row, rows()) ? undefined : row;
    });
}

/** Show a toast once the file that a page shows is imported. */
export function useImportToast(): void {
    // compare the file with the one before
    const locale = useLocale();
    const toaster = useToast();
    const rows = useImports();
    const waiting = useImport();
    createEffect(
        () => ({
            row: waiting(),
            rows: rows(),
            title: locale().render(t.context("title")`Imported`),
        }),
        ({ row, rows: current, title }, previous) => {
            const last = current.find(({ id }) => id === previous?.row?.id);
            if (row === undefined && last !== undefined && isImported(last, current)) {
                toaster.success(title);
            }
        },
    );
}

/** Report whether a file is imported, which has a copy made before it. */
function isImported(row: BackupItem, rows: readonly BackupItem[]): boolean {
    return Backup.phase(row) === "copied" && copyOf(rows, row) !== undefined;
}

/** Render an import: the question before it, how far it is, and why it failed. */
export function BackupImport(properties: {
    /** The file, as the space read it. */
    readonly row: BackupItem;
    /** The answer beside the import, such as the one that deletes a new space. */
    readonly children?: JSX.Element;
}): JSX.Element {
    // read whether the space has nothing yet, and its title
    const locale = useLocale();
    const actions = useActions();
    const [isBusy, setBusy] = createSignal(false);
    const phase = () => Backup.phase(properties.row);
    const client = useClient({ backup });
    const isNew = createMemo(async () => await client.backup.isNew({}));
    const comparison = useBackupComparison(() => properties.row);
    const view = useView();
    const accounts = useClient({ space: account.space }, { scope: () => view().account });
    const spaces = useQuery(() => accounts.space.findMany({ where: { id: view().space } }));
    const title = () => {
        // write the space, and that it has objects of its own before the import
        const found = spaces()[0]?.title ?? "";

        return phase() === "copied" && !isNew() ? locale().render(INTO, { space: found }) : found;
    };

    // write how far it is
    const status = () => locale().render(PHASES[phase()].title);

    // send another file after a failure, which replaces this one
    const [file, setFile] = createSignal<File>();
    const picker = createFilePicker({ accept: EXPORT_EXTENSION });
    const pick = () => picker.selectFiles(([picked]) => void setFile(picked?.file));
    const isInvalid = () => properties.row.conditions[READY_CONDITION]?.reason === "FILE_INVALID";
    const isReadable = () => properties.row.file !== null && !isInvalid();
    const failure = () => {
        // write what to do only where the page can do it
        const reason = properties.row.conditions[READY_CONDITION]?.reason;
        const isLost = phase() === "copyFailed" && !isReadable();

        return isLost && Backup.remedy(reason) === undefined
            ? locale().render(NOT_IMPORTED)
            : failureOf(properties.row, PHASES[phase()].description, locale());
    };

    // import the file, and follow how far it is
    const isRunning = () =>
        failure() === undefined && (phase() === "copying" || phase() === "restoring");
    const step = () => RESTORE_STEPS.indexOf(properties.row.restore?.step ?? "") + 1;
    const run = async () => {
        // read a failed file again, else import it without a second question
        const { file: stored, title: name } = properties.row;
        setBusy(true);
        try {
            if (phase() === "copyFailed" && stored !== null) {
                await client.backup.import({ file: stored, title: name });
            } else {
                await client.backup.restore({ id: properties.row.id });
            }
        } catch (error) {
            actions.fail(IMPORT_CHANGE, error);
        } finally {
            setBusy(false);
        }
    };

    return (
        <>
            <PageHeader>
                <Show when={spaces()[0]}>
                    {(row) => (
                        <PageIcon>
                            <ObjectAvatar
                                reference={account.space.reference(view().account, row().id)}
                                size="lg"
                                shape="square"
                            />
                        </PageIcon>
                    )}
                </Show>

                {/* Space, with the answers beside it */}
                <div {...style.attrs(styles.head)}>
                    <PageTitle>{title()}</PageTitle>
                    <Show when={!isRunning()}>
                        <div {...style.attrs(styles.answers)}>
                            {properties.children}
                            <Show when={phase() === "copyFailed" && !isReadable()}>
                                <Button disabled={file() !== undefined} onClick={pick}>
                                    {locale().render(t.context("action")`Choose file`)}
                                </Button>
                            </Show>
                            <Show
                                when={
                                    phase() !== "partial" &&
                                    (phase() !== "copyFailed" || isReadable())
                                }
                            >
                                <Button loading={isBusy()} onClick={() => void run()}>
                                    {locale().render(phase() === "copied" ? IMPORT : AGAIN)}
                                </Button>
                            </Show>
                        </div>
                    </Show>
                </div>

                {/* Date of the file, else how far it is */}
                <PageDescription>
                    <Show
                        when={phase() === "copied" ? properties.row.copiedAt : undefined}
                        fallback={status()}
                    >
                        {(copiedAt) => <>{locale().date(copiedAt(), { dateStyle: "medium" })}</>}
                    </Show>
                </PageDescription>
            </PageHeader>

            {/* Contents, progress or failure */}
            <Switch>
                <Match when={file()}>
                    {(picked) => (
                        <BackupUpload
                            space={properties.row.scope}
                            file={picked()}
                            onDone={() => setFile(undefined)}
                        />
                    )}
                </Match>
                <Match when={failure()}>
                    {(each) => <p {...style.attrs(styles.line)}>{each()}</p>}
                </Match>
                <Match when={isRunning()}>
                    <Progress
                        aria-label={status()}
                        value={step() === 0 ? undefined : step()}
                        max={RESTORE_STEPS.length}
                    >
                        <ProgressTrack>
                            <ProgressRange />
                        </ProgressTrack>
                    </Progress>
                </Match>
                <Match when={phase() === "copied"}>
                    <AsyncBoundary fallback={<SkeletonText lines={3} />}>
                        <Show when={comparison()}>
                            {(compared) => (
                                <ImportContents
                                    comparison={compared()}
                                    omissions={properties.row.omitted}
                                    isNew={isNew()}
                                />
                            )}
                        </Show>
                    </AsyncBoundary>
                </Match>
            </Switch>
        </>
    );
}
