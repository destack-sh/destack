import type { Clock, Network } from "@destack/environment";

/** What a file dialog offers. */
export interface FileDialogOptions {
    /** The types it offers, as an input's `accept` writes them, such as `image/*,.json`. */
    readonly accept: string;
    /** Whether several files may be chosen. */
    readonly isMultiple: boolean;
}

/** The browser's dialogs that open and save the person's files. */
export class FileDialog {
    /** The page whose inputs and links open the dialogs. */
    readonly document: Document;
    /** The clock that frees saved files' addresses. */
    readonly clock: Pick<Clock, "setTimeout">;

    /** Make the file dialogs of a page. */
    constructor(document: Document, clock: Pick<Clock, "setTimeout">) {
        this.document = document;
        this.clock = clock;
    }

    /** Ask the person for files, none when they cancel. */
    open(options: FileDialogOptions): Promise<File[]> {
        // open a file input of the types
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

    /** Open the file at an address in a new tab, or save a file that the browser cannot show. */
    show(address: string): void {
        // follow a link to the file
        const link = this.document.createElement("a");
        link.href = address;
        link.target = "_blank";
        link.rel = "noreferrer";
        link.click();
    }

    /** Save the file at an address, read with the page's session, to the person's downloads. */
    async download(address: string, name: string, network: Pick<Network, "fetch">): Promise<void> {
        // read the file
        const response = await network.fetch(new Request(address, { credentials: "include" }));
        if (!response.ok) {
            throw new TypeError(
                `file '${address}' is invalid: it answers '${String(response.status)}'`,
            );
        }

        // save it
        this.save(await response.blob(), name);
    }

    /** Save a file to the person's downloads. */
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
