import { Failure } from "@destack/error";
import { backup } from "@destack/installation/object";
import { t } from "@destack/locale";
import type { Upload } from "@destack/object/client";
import {
    createSignal,
    type JSX,
    makePageLeave,
    onCleanup,
    untrack,
    useActions,
    useClient,
    useLocale,
} from "@destack/view";
import { FileItem } from "../file-item/index.ts";

/** The media type of a space's file. */
const FILE_TYPE = "application/octet-stream";

/** What a failed import did. */
export const NOT_IMPORTED = t`Nothing was imported.`;

/** What to do after a failure without a known reason. */
export const TRY_AGAIN = t.context("label")`Try again.`;

/** Send a file to a space, which reads it as an import that waits for an answer. */
export function BackupUpload(properties: {
    /** The identifier of the space. */
    readonly space: string;
    /** The file. */
    readonly file: File;
    /** Continue once the space has the file. */
    readonly onDone: () => void;
}): JSX.Element {
    // send the file, and confirm before the page closes
    const locale = useLocale();
    const actions = useActions();
    let clear: (() => void) | undefined;
    const [refusal, setRefusal] = createSignal<string>();
    const [isFinal, setFinal] = createSignal(false);
    const client = useClient({ backup }, { scope: () => properties.space });
    const send = (): Upload => {
        // send the parts of the file
        const { file } = properties;
        const upload = client.backup.upload(file, { name: file.name, type: FILE_TYPE });
        const leave = makePageLeave();
        clear = leave;
        setRefusal(undefined);
        setFinal(false);

        // import it, and show a refusal on the file as a failure to send it
        upload.done
            .then((stored) => client.backup.import({ file: stored, title: file.name }))
            .finally(leave)
            .then(properties.onDone, (error: unknown) => {
                // show a failure to send it by the upload alone
                if (upload.error !== undefined) {
                    return;
                }

                // write the refusal's own words, and offer another attempt where it can help
                const { description, arguments: values } = actions.describe(Failure.of(error), []);
                const isRefused = description === undefined && Failure.isRefusal(error);
                const sentences = isRefused ? [NOT_IMPORTED] : [NOT_IMPORTED, TRY_AGAIN];
                setRefusal(
                    (description === undefined || description === null ? sentences : [description])
                        .map((sentence) => locale().render(sentence, values))
                        .join(" "),
                );
                setFinal(isRefused);

                // report an unexpected failure
                if (!Failure.isRefusal(error)) {
                    reportError(error);
                }
            });

        return upload;
    };
    const [upload, setUpload] = createSignal(untrack(send));
    onCleanup(() => {
        // stop sending, and let the page close at once
        untrack(upload).cancel();
        clear?.();
    });

    return (
        <FileItem
            file={properties.file}
            upload={upload()}
            {...(refusal() === undefined ? {} : { error: refusal() })}
            {...(isFinal() ? {} : { onRetry: () => void setUpload(() => send()) })}
        />
    );
}
