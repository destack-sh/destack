import { file, type MethodMessage, type ObjectFile } from "@destack/object";
import type { ObjectClient, Upload } from "@destack/object/client";
import { schema } from "@destack/schema";
import type { ObjectReference } from "@destack/sync";
import { type Accessor, createSignal, makePageLeave, type MutationClient } from "@destack/view";

/** The part of a new file's row an upload reads: its identifier. */
const CREATED = schema.looseObject({ id: schema.string().min(1) });

/** A file on its way under an object, until it lands as a file object. */
export interface ObjectUpload {
    /** The file. */
    readonly file: File;
    /** The upload sending it. */
    readonly upload: Upload;
    /** Take the file objects its batch adds with their files, such as to embed them. */
    readonly land: (
        landed: readonly { readonly object: ObjectReference; readonly file: ObjectFile }[],
    ) => void;
}

/** The files a person sends under an object, created as file objects on arrival. */
export class ObjectUploads {
    /** The files on their way, and failed ones until they are sent again or removed. */
    readonly list: Accessor<readonly ObjectUpload[]>;
    /** Update the list from its latest value, flushed or pending. */
    readonly #setList: (change: (list: readonly ObjectUpload[]) => readonly ObjectUpload[]) => void;
    /** The object the files go under. */
    readonly #owner: Accessor<ObjectReference>;
    /** The client the files and their objects go through. */
    readonly #client: ObjectClient<{ readonly file: typeof file }> & MutationClient;

    /** Send files under an object through its client. */
    constructor(
        owner: Accessor<ObjectReference>,
        client: ObjectClient<{ readonly file: typeof file }> & MutationClient,
    ) {
        // start with no files
        const [list, setList] = createSignal<readonly ObjectUpload[]>([], { ownedWrite: true });
        this.list = list;
        this.#setList = setList;
        this.#owner = owner;
        this.#client = client;
    }

    /** Send files as one batch, handing the file objects that arrive to land. */
    send(files: readonly File[], land: ObjectUpload["land"] = () => undefined): void {
        // list each file with its upload
        const entries = files.map((each) => ({
            file: each,
            upload: this.#client.file.upload(each, { name: each.name, type: each.type }),
            land,
        }));
        this.#setList((list) => [...list, ...entries]);

        // ask the person before the page leaves, and add the arrived files as objects
        const clear = makePageLeave();
        const landed = Promise.allSettled(entries.map((each) => each.upload.done)).then(
            async (settled) => {
                // take the files that arrived
                const arrived = entries.flatMap((each, index) => {
                    const result = settled[index];

                    return result?.status === "fulfilled"
                        ? [{ entry: each, content: result.value }]
                        : [];
                });

                // land the added files
                const added = await Promise.all(
                    arrived.map(async (each) => ({
                        object: await this.#add(each.entry, each.content),
                        file: each.content,
                    })),
                );
                if (added.length > 0) {
                    land(added);
                }
                for (const { entry } of arrived) {
                    this.#drop(entry);
                }
            },
        );
        landed.finally(clear).catch((error: unknown) => globalThis.reportError(error));
    }

    /** Send a failed file again, landing where it was asked to. */
    retry(entry: ObjectUpload): void {
        this.#drop(entry);
        this.send([entry.file], entry.land);
    }

    /** Stop sending a file and remove it. */
    remove(entry: ObjectUpload): void {
        entry.upload.cancel();
        this.#drop(entry);
    }

    /** Add an arrived file under the owner, answering its reference. */
    async #add(entry: ObjectUpload, content: ObjectFile): Promise<ObjectReference> {
        // create the file under the owner
        const owner = this.#owner();
        const created = this.#client.$mutation(
            {
                key: `${file.name}-create`,
                message: (which: MethodMessage) => file.message("create", which, file.amount(1)),
            },
            (mutation) =>
                mutation.call(file, "create", {
                    parent: { packageId: owner.packageId, type: owner.type, id: owner.id },
                    content,
                    name: entry.file.name,
                    description: "",
                }),
        );
        const { id } = CREATED.parse(await created.predicted);

        return { packageId: file.package.id, type: file.name, scope: owner.scope, id };
    }

    /** Remove a file from the list. */
    #drop(entry: ObjectUpload): void {
        this.#setList((list) => list.filter((each) => each !== entry));
    }
}
