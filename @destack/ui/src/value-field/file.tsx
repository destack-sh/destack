import { ObjectFile, type ObjectType } from "@destack/object";
import type { ObjectCollection, Upload } from "@destack/object/client";
import type { ObjectReference } from "@destack/sync";
import { createContext, createSignal, type JSX, Show, useContext } from "@destack/view";
import { Dropzone } from "../dropzone/index.ts";
import { FileItem } from "../file-item/index.ts";
import { FormContext } from "../form/index.ts";
import type { ValueInputProperties } from "./value-field.tsx";

/** Where the files of an object being edited go, and the object, whose stored files show. */
export interface ObjectFiles {
    /** The collection of the object, which sends its files. */
    readonly collection: Pick<ObjectCollection<ObjectType>, "upload">;
    /** The object, null while a form creates it. */
    readonly object: ObjectReference | null;
}

/** The files of the nearest object being edited, as in a form or on its page, null outside one. */
export const FilesContext = createContext<ObjectFiles | null>(null);

/** A file a person dropped, and the upload sending it. */
interface SentFile {
    /** The file. */
    readonly file: File;
    /** The upload sending it. */
    readonly upload: Upload;
}

/** Render the input of a file: a zone to drop one in, then the file as it is sent and stored. */
export function FileInput(properties: ValueInputProperties): JSX.Element {
    // read where files go, refusing an input outside a form that takes files
    const files = useContext(FilesContext);
    const form = useContext(FormContext);
    if (files === null) {
        throw new TypeError("a file input needs an object being edited around it");
    }

    // send a dropped file, holding the form until it arrives as the stored file
    const [sent, setSent] = createSignal<SentFile | undefined>(undefined, { ownedWrite: true });
    const send = (file: File) => {
        // start it, and give the stored file once it arrives
        const upload = files.collection.upload(file, { name: file.name, type: file.type });
        form?.wait(upload.done);
        setSent({ file, upload });
        upload.done.then(
            (stored) => properties.onValueChange(stored),
            // leave a failure to the file, which shows it from its upload
            () => undefined,
        );
    };
    const remove = () => {
        sent()?.upload.cancel();
        setSent(undefined);
        properties.onValueChange(undefined);
    };

    // show the file on its way, else the stored one, else the zone
    const stored = () =>
        properties.value === undefined ? undefined : ObjectFile.parse(properties.value);

    return (
        <Show
            when={sent()}
            fallback={
                <Show
                    when={stored()}
                    fallback={
                        <Dropzone
                            aria-label={properties["aria-label"]}
                            disabled={properties.disabled}
                            onFiles={([file]) => {
                                if (file !== undefined) {
                                    send(file);
                                }
                            }}
                        />
                    }
                >
                    {(file) => <FileItem file={file()} onRemove={remove} />}
                </Show>
            }
        >
            {(each) => (
                <FileItem
                    file={each().file}
                    source={each().file}
                    upload={each().upload}
                    onRetry={() => send(each().file)}
                    onRemove={remove}
                />
            )}
        </Show>
    );
}
