import { For, type JSX } from "@destack/view";
import { FileItem, type FileItemProperties } from "../file-item/index.ts";
import type { ObjectUploads } from "./object-upload.ts";

/** The properties of a batch's file items. */
export interface ObjectUploadItemsProperties {
    /** The batch whose files are on their way. */
    readonly uploads: ObjectUploads;
    /** The size of each item. */
    readonly size?: FileItemProperties["size"];
}

/** Render a file item for each file on its way, with its progress, retry and removal. */
export function ObjectUploadItems(properties: ObjectUploadItemsProperties): JSX.Element {
    return (
        <For each={properties.uploads.list()}>
            {(entry) => (
                <FileItem
                    size={properties.size}
                    file={entry.file}
                    source={entry.file}
                    upload={entry.upload}
                    onRetry={() => properties.uploads.retry(entry)}
                    onRemove={() => properties.uploads.remove(entry)}
                />
            )}
        </For>
    );
}
