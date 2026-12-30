import { Backup, backup, BACKUP_STEP_TITLES, type BackupPhase } from "@destack/installation/object";
import { EXPORT_EXTENSION } from "@destack/installation/package";
import { type Message, t } from "@destack/locale";
import * as style from "@destack/style";
import { space } from "@destack/theme/tokens.stylex";
import {
    type Accessor,
    createMemo,
    createSignal,
    type JSX,
    Match,
    Show,
    Switch,
    useActions,
    useLocale,
} from "@destack/view";
import { createFilePicker } from "@destack/view/primitives/upload";
import { AsyncBoundary } from "../boundary/index.ts";
import { Button } from "../button/index.ts";
import {
    Card,
    CardContent,
    CardDescription,
    CardFooter,
    CardHeader,
    CardTitle,
} from "../card/index.ts";
import { SkeletonText } from "../skeleton/index.ts";
import { type BackupItem, useBackups } from "./backups.ts";
import { BackupSize } from "./contents.tsx";
import { BackupQuestion, restoreBackup } from "./restore.tsx";
import { BackupTitle } from "./revision.tsx";
import { BackupUpload, NOT_IMPORTED } from "./upload.tsx";

/** What an import does by its phase, and what a person can do about a failure. */
const PHASES: Readonly<
    Record<BackupPhase, { readonly title: Message; readonly description?: Message }>
> = {
    copying: { title: t.context("title")`Reading the file` },
    copied: { title: t.context("title")`Import waits for you` },
    failed: {
        title: t.context("title")`Import failed`,
        description: t`The file could not be read. Nothing was imported.`,
    },
    restoring: { title: t.context("title")`Importing` },
    partial: {
        title: t.context("title")`Imported in part`,
        description: t`Undo the import in the history.`,
    },
    unrestored: {
        title: t.context("title")`Import failed`,
        description: NOT_IMPORTED,
    },
};

/** The styles of an import. */
const styles = style.create({
    // line up the answers after the comparison
    answers: { display: "flex", justifyContent: "flex-end", gap: space[2] },
});

/** Read the file that the space has not imported yet, absent for none. */
export function useImport(): Accessor<BackupItem | undefined> {
    const rows = useBackups();

    return createMemo(() => {
        // leave out one that a restore finished, which made a copy before it
        const restored = new Set(rows().map(({ undoes }) => undoes?.id));

        // read the last one, which replaces a file that failed before it
        const row = rows().find(({ reason }) => reason === "import");
        const isDone = row !== undefined && restored.has(row.id) && Backup.phase(row) === "copied";

        return isDone ? undefined : row;
    });
}

/** Render an import that waits for an answer: what it changes, and how it goes. */
export function BackupImport(properties: {
    /** The file, as the space read it. */
    readonly row: BackupItem;
    /** The answers beside the restore, such as the one that deletes a new space. */
    readonly children?: JSX.Element;
}): JSX.Element {
    // import it without a second question, as the page shows what changes
    const locale = useLocale();
    const actions = useActions();
    const [isBusy, setBusy] = createSignal(false);
    const phase = () => Backup.phase(properties.row);

    // send another file after a failure, which replaces this one
    const [file, setFile] = createSignal<File>();
    const picker = createFilePicker({ accept: EXPORT_EXTENSION });
    const pick = () => picker.selectFiles(([picked]) => void setFile(picked?.file));
    const failure = () => {
        // write the reason that a person can change, else what is unchanged
        const { row } = properties;

        return Backup.failure(row) === undefined ? PHASES[phase()].description : Backup.remedy(row);
    };
    const isAnswerable = () => phase() === "copied" || phase() === "unrestored";
    const run = async (element: Element) => {
        // refuse another press until the restore starts
        setBusy(true);
        try {
            const { scope, id } = properties.row;
            await actions.run(restoreBackup, element, { id: backup.reference(scope, id) });
        } finally {
            setBusy(false);
        }
    };

    return (
        <Card data-slot="backup-import">
            <CardHeader>
                <CardTitle>{locale().render(PHASES[phase()].title)}</CardTitle>
                <CardDescription>
                    <BackupTitle row={properties.row} />
                    <Show when={properties.row.size !== null}>
                        {" · "}
                        <BackupSize row={properties.row} />
                    </Show>
                </CardDescription>
            </CardHeader>
            <CardContent>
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
                    <Match when={properties.row.restore ?? undefined}>
                        {(running) => (
                            <p role="status">
                                {locale().render(BACKUP_STEP_TITLES[running().step])}
                            </p>
                        )}
                    </Match>
                    <Match when={failure()}>{(each) => <p>{locale().render(each())}</p>}</Match>
                    <Match when={phase() === "copied"}>
                        <AsyncBoundary fallback={<SkeletonText lines={4} />}>
                            <BackupQuestion id={properties.row.id} />
                        </AsyncBoundary>
                    </Match>
                </Switch>
            </CardContent>
            <Show when={phase() !== "restoring"}>
                <CardFooter xstyle={styles.answers}>
                    {properties.children}
                    <Show when={phase() === "failed"}>
                        <Button size="sm" disabled={file() !== undefined} onClick={pick}>
                            {locale().render(t.context("action")`Choose file`)}
                        </Button>
                    </Show>
                    <Show when={isAnswerable()}>
                        <Button
                            size="sm"
                            loading={isBusy()}
                            onClick={(event) => void run(event.currentTarget)}
                        >
                            {locale().render(t.context("action")`Import`)}
                        </Button>
                    </Show>
                </CardFooter>
            </Show>
        </Card>
    );
}
