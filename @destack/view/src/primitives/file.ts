import type { Clock } from "@destack/environment";

/** The files a picker offers: their types, and whether several may be chosen. */
export interface FilePickOptions {
    /** The types it offers, as an input's `accept` writes them, such as `image/*,.json`. */
    readonly accept: string;
    /** Whether several files may be chosen. */
    readonly isMultiple: boolean;
}

/** The person's own files, picked and saved through the browser, as its file pickers do. */
export class LocalFiles {
    /** The page whose inputs and links open the pickers. */
    readonly document: Document;
    /** The clock that frees saved files' addresses. */
    readonly clock: Pick<Clock, "setTimeout">;

    /** Make the files of a page, freed by a clock. */
    constructor(document: Document, clock: Pick<Clock, "setTimeout">) {
        this.document = document;
        this.clock = clock;
    }

    /** Ask the person for files with the browser's picker, none when they cancel. */
    pick(options: FilePickOptions): Promise<File[]> {
        // open a file input of the types, which settles on a choice or a cancel
        const input = this.document.createElement("input");
        input.type = "file";
        input.accept = options.accept;
        input.multiple = options.isMultiple;
        const { promise, resolve } = Promise.withResolvers<File[]>();
        input.addEventListener("change", () => resolve([...(input.files ?? [])]), { once: true });
        input.addEventListener("cancel", () => resolve([]), { once: true });
        input.click();

        return promise;
    }

    /** Save a file to the person's downloads under a name; browsers may drop one freed at once. */
    save(blob: Blob, name: string): void {
        // follow a link to the file's address
        const address = URL.createObjectURL(blob);
        const link = this.document.createElement("a");
        link.href = address;
        link.download = name;
        link.click();

        // free the address on a later task
        this.clock.setTimeout(() => URL.revokeObjectURL(address));
    }
}
