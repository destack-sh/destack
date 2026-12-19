import { t } from "@destack/locale";
import type { LogPosition } from "@destack/db";
import {
    type Choice,
    comment,
    file,
    type MethodMessage,
    type ObjectFile,
    type ObjectType,
    type TextAnchor,
    type TextLine,
} from "@destack/object";
import type { ObjectClient, Upload } from "@destack/object/client";
import { present, schema } from "@destack/schema";
import { Mention } from "@destack/object/markdown";
import { Subject } from "@destack/sync";
import {
    type Accessor,
    createContext,
    type MutationClient,
    createSignal,
    For,
    type JSX,
    Show,
    untrack,
    useLocale,
    useSearch,
    useClient,
    useContext,
    useTextField,
} from "@destack/view";
import { ChoiceIcon } from "../choice-icon/index.ts";
import {
    TextEditor,
    TEXT_EDITOR_BLOCKS,
    TextEditorBubble,
    TextEditorBubbleActions,
    TextEditorContent,
    TextEditorHandle,
    TEXT_EDITOR_MARKS,
    TextEditorMenu,
    TextEditorMenuBlocks,
    TextEditorMenuItem,
    type TextEditorMenuState,
    type TextEditorState,
    useTextEditor,
    useTextEditorMenu,
} from "../text-editor/index.ts";
import { ListBoxGroup, ListBoxGroupLabel } from "../list-box/index.ts";
import { createFilePicker } from "@destack/view/primitives/upload";
import { Icon } from "../icon/index.ts";
import { ObjectNavigationContext } from "../object-chip/index.ts";
import { FileItem, FileItemGroup } from "../file-item/index.ts";
import { ToolbarSeparator } from "../toolbar/index.ts";
import { ObjectTextCommentButton, ObjectTextComments } from "./comment.tsx";

/** The part of a new object's row the menu embeds: its identifier. */
const CREATED = schema.looseObject({ id: schema.string().min(1) });

/** The object an embed line shows. */
const EMBEDDED = schema.looseObject({ object: schema.looseObject({ id: schema.string() }) });

/** The most objects an @ offers: as many as a short list shows without scrolling. */
const MENTIONS = 8;

/** The most objects a slash offers to embed, below its blocks: half of what an @ offers. */
const EMBEDS = 4;

/** The properties of an object's text. */
export interface ObjectTextProperties {
    /** The object's type. */
    readonly object: ObjectType;
    /** The object's scope. */
    readonly scope: string;
    /** The object's identifier. */
    readonly id: string;
    /** The text field it shows and writes. */
    readonly field: string;
    /** What shows while the text is empty, such as Add a description…. */
    readonly placeholder: string;
    /** The log position to show the text at, read-only, the live text when absent. */
    readonly at?: LogPosition | undefined;
    /** Whether people only read the text, as a preview shows it. */
    readonly readonly?: boolean;
}

/** Edit an object's text field in place, live, or show it read-only as it stood at a position. */
export function ObjectText(properties: ObjectTextProperties): JSX.Element {
    // follow the one object's text, which a new object renders anew
    const { object, id, field, at } = untrack(() => ({
        object: properties.object,
        id: properties.id,
        field: properties.field,
        at: properties.at,
    }));

    // read it live, else as it stood
    const text = useTextField(object, id, field, {
        scope: () => properties.scope,
        ...(at === undefined ? {} : { at }),
    });
    const locale = useLocale();
    const isReadonly = () => at !== undefined || properties.readonly === true;
    const label = object.field(field)?.label ?? field;

    return (
        // build an editor per opened buffer
        <Show when={text()} keyed>
            {(buffer) => (
                <TextEditor text={buffer} kinds={TEXT_EDITOR_BLOCKS} marks={TEXT_EDITOR_MARKS}>
                    <ObjectTextUploadsProvider object={object} scope={properties.scope} id={id}>
                        {/* Text, taking pasted and dropped files, then the files on their way */}
                        <ObjectTextContent
                            object={object}
                            scope={properties.scope}
                            id={id}
                            aria-label={locale().capitalize(locale().render(label))}
                            placeholder={properties.placeholder}
                            readonly={isReadonly()}
                        />

                        {/* Menus, bubble and handle, for editing */}
                        <Show when={!isReadonly()}>
                            <TextEditorMenu
                                trigger="/"
                                aria-label={locale().render(t.context("title")`Blocks`)}
                            >
                                {/* New child, in a type nested in itself */}
                                <Show
                                    when={
                                        object.tree !== undefined &&
                                        Object.hasOwn(object.methods, "create")
                                    }
                                >
                                    <ObjectTextChild
                                        object={object}
                                        scope={properties.scope}
                                        id={id}
                                    />
                                </Show>
                                <TextEditorMenuBlocks />

                                {/* Files, in a type that takes them */}
                                <Show when={object.attaches(file)}>
                                    <ObjectTextMedia />
                                </Show>

                                {/* Objects the search finds, to embed */}
                                <ObjectTextEmbeds id={id} />
                            </TextEditorMenu>
                            <ObjectTextMentions id={id} />
                            <TextEditorBubble>
                                <TextEditorBubbleActions />

                                {/* Comment, in a type that takes comments */}
                                <Show when={object.attaches(comment)}>
                                    <ToolbarSeparator />
                                    <ObjectTextCommentButton />
                                </Show>
                            </TextEditorBubble>

                            {/* Threads on the text, in a type that takes comments */}
                            <Show when={object.attaches(comment)}>
                                <ObjectTextComments object={object} id={id} field={field} />
                            </Show>
                            <TextEditorHandle />
                        </Show>
                    </ObjectTextUploadsProvider>
                </TextEditor>
            )}
        </Show>
    );
}

/** The object whose text it is. */
interface ObjectTextOwner {
    /** The object's type. */
    readonly object: ObjectType;
    /** The object's scope. */
    readonly scope: string;
    /** The object's identifier. */
    readonly id: string;
}

/** Render an object's text, sending pasted and dropped files as files under the object. */
function ObjectTextContent(
    properties: ObjectTextOwner & {
        /** The text's accessible label. */
        readonly "aria-label": string;
        /** What shows while the text is empty. */
        readonly placeholder: string;
        /** Whether people only read the text. */
        readonly readonly: boolean;
    },
): JSX.Element {
    const uploads = useObjectTextUploads();
    const locale = useLocale();

    return (
        <>
            {/* Text */}
            <TextEditorContent
                aria-label={properties["aria-label"]}
                placeholder={properties.placeholder}
                readonly={properties.readonly}
                {...(properties.object.attaches(file)
                    ? { onFiles: (files: readonly File[]) => uploads.send(files) }
                    : {})}
            />

            {/* Files on their way, each with its progress */}
            <Show when={uploads.list().length > 0}>
                <FileItemGroup aria-label={locale().render(t.context("label")`Uploads`)}>
                    <For each={uploads.list()}>
                        {(entry) => (
                            <FileItem
                                file={{
                                    name: entry.file.name,
                                    size: entry.file.size,
                                    type: entry.file.type,
                                }}
                                source={entry.file}
                                upload={entry.upload}
                                onRetry={() => uploads.retry(entry)}
                                onRemove={() => uploads.remove(entry)}
                            />
                        )}
                    </For>
                </FileItemGroup>
            </Show>
        </>
    );
}

/** Render the Media items, which pick images or any files to send and embed. */
function ObjectTextMedia(): JSX.Element {
    // pick files after the menu closes, then send them
    const locale = useLocale();
    const uploads = useObjectTextUploads();
    const pick = (menu: TextEditorMenuState, accept: string) => {
        menu.clear();
        const picker = createFilePicker({ accept, multiple: true });
        picker.selectFiles((chosen) => uploads.send(chosen.map((each) => each.file)));
    };

    return (
        <ListBoxGroup>
            <ListBoxGroupLabel>{locale().render(t.context("title")`Media`)}</ListBoxGroupLabel>
            <TextEditorMenuItem
                onSelect={(menu) => pick(menu, "image/*")}
                textValue={locale().render(t.context("title")`Image`)}
                keywords={["picture", "photo"]}
            >
                <Icon icon="image" />
                {locale().render(t.context("title")`Image`)}
            </TextEditorMenuItem>
            <TextEditorMenuItem
                onSelect={(menu) => pick(menu, "")}
                textValue={locale().render(t.context("title")`File`)}
                keywords={["upload", "attachment"]}
            >
                <Icon icon="paperclip" />
                {locale().render(t.context("title")`File`)}
            </TextEditorMenuItem>
        </ListBoxGroup>
    );
}

/** A file an object's text sends, until it lands in the text as an embed. */
interface ObjectTextUpload {
    /** The file. */
    readonly file: File;
    /** The upload sending it. */
    readonly upload: Upload;
    /** Where in the text it was asked for. */
    readonly asked: TextAnchor;
}

/** The files an object's text sends: each batch lands where it was asked for once it arrives. */
class ObjectTextUploads {
    /** The files on their way, and failed ones until they are sent again or removed. */
    readonly list: Accessor<readonly ObjectTextUpload[]>;
    /** Update the list from its latest value, flushed or pending. */
    readonly #setList: (
        change: (list: readonly ObjectTextUpload[]) => readonly ObjectTextUpload[],
    ) => void;
    /** The object whose text it is. */
    readonly #owner: ObjectTextOwner;
    /** The client the files and their objects go through. */
    readonly #client: ObjectClient<{ readonly file: typeof file }> & MutationClient;
    /** The editor the files land in. */
    readonly #editor: TextEditorState;

    /** Send files under an object, through its client, into its editor. */
    constructor(
        owner: ObjectTextOwner,
        client: ObjectClient<{ readonly file: typeof file }> & MutationClient,
        editor: TextEditorState,
    ) {
        // start with no files
        const [list, setList] = createSignal<readonly ObjectTextUpload[]>([], {
            ownedWrite: true,
        });
        this.list = list;
        this.#setList = setList;
        this.#owner = owner;
        this.#client = client;
        this.#editor = editor;
    }

    /** Send files as one batch, where the caret is now. */
    send(files: readonly File[]): void {
        this.#start(files, this.#editor.state.edges.head);
    }

    /** Send a failed file again, to where it was asked for. */
    retry(entry: ObjectTextUpload): void {
        this.#drop(entry);
        this.#start([entry.file], entry.asked);
    }

    /** Stop sending a file and remove it. */
    remove(entry: ObjectTextUpload): void {
        entry.upload.cancel();
        this.#drop(entry);
    }

    /** Start a batch, which lands its arrived files together once every file settles. */
    #start(files: readonly File[], asked: TextAnchor): void {
        // list each file with its upload
        const entries = files.map((each) => ({
            file: each,
            upload: this.#client.file.upload(each, { name: each.name, type: each.type }),
            asked,
        }));
        this.#setList((list) => [...list, ...entries]);

        // add the arrived files as objects, embed them, and keep the failed ones listed
        const landed = Promise.allSettled(entries.map((each) => each.upload.done)).then(
            async (settled) => {
                // take the files that arrived
                const arrived = entries.flatMap((each, index) => {
                    const result = settled[index];

                    return result?.status === "fulfilled"
                        ? [{ entry: each, content: result.value }]
                        : [];
                });

                // embed them together where they were asked for, then unlist them
                const embeds = await Promise.all(
                    arrived.map((each) => this.#add(each.entry, each.content)),
                );
                if (embeds.length > 0) {
                    this.#editor.state.insertAt(asked, embeds);
                }
                for (const { entry } of arrived) {
                    this.#drop(entry);
                }
            },
        );
        landed.then(undefined, (error: unknown) => globalThis.reportError(error));
    }

    /** Add an arrived file under the object, answering its embed. */
    async #add(entry: ObjectTextUpload, content: ObjectFile) {
        // create the file under the object
        const created = this.#client.$mutation(
            {
                key: `${file.name}-create`,
                message: (which: MethodMessage) => file.message("create", which, file.amount(1)),
            },
            (mutation) =>
                mutation.call(file, "create", {
                    parent: {
                        packageId: this.#owner.object.package.id,
                        type: this.#owner.object.name,
                        id: this.#owner.id,
                    },
                    content,
                    name: entry.file.name,
                    description: "",
                }),
        );
        const { id } = CREATED.parse(await created.predicted);
        const object = {
            packageId: file.package.id,
            type: file.name,
            scope: this.#owner.scope,
            id,
        };

        return {
            node: { type: "embed", value: { object, layout: null, width: null }, depth: 0 },
        } as const;
    }

    /** Remove a file from the list. */
    #drop(entry: ObjectTextUpload): void {
        this.#setList((list) => list.filter((each) => each !== entry));
    }
}

/** The uploads of the object text around, absent outside one. */
const ObjectTextUploadsContext = createContext<ObjectTextUploads | null>(null);

/** Give an object text's parts one owner of the files it sends. */
function ObjectTextUploadsProvider(
    properties: ObjectTextOwner & { readonly children: JSX.Element },
): JSX.Element {
    const uploads = new ObjectTextUploads(properties, useClient({ file }), useTextEditor());

    return (
        <ObjectTextUploadsContext value={uploads}>{properties.children}</ObjectTextUploadsContext>
    );
}

/** Read the uploads of the object text around. */
function useObjectTextUploads(): ObjectTextUploads {
    const uploads = useContext(ObjectTextUploadsContext);
    if (uploads === null) {
        throw new TypeError("an object text's parts need an object text around them");
    }

    return uploads;
}

/** Render the item that adds an object under this one and embeds its card, such as New page. */
function ObjectTextChild(properties: ObjectTextOwner): JSX.Element {
    // create through the type's own method, under its action's title and icon
    const { object } = properties;
    const client = useClient({ child: object });
    const navigation = useContext(ObjectNavigationContext);
    const editor = useTextEditor();
    const locale = useLocale();
    const action = object.action("create");
    const title = () => locale().render(action.title);

    // add the object, embed it and enter it
    const add = async (menu: TextEditorMenuState) => {
        // create it under this object
        const parent = { packageId: object.package.id, type: object.name, id: properties.id };
        const change = {
            key: `${object.name}-create`,
            message: (which: MethodMessage) => object.message("create", which, object.amount(1)),
        };
        const created = client.$mutation(change, (mutation) =>
            mutation.call(object, "create", { parent }),
        );
        created.then(undefined, (error: unknown) => globalThis.reportError(error));

        // put its card where the slash was
        const { id } = CREATED.parse(await created.predicted);
        const child = {
            packageId: object.package.id,
            type: object.name,
            scope: properties.scope,
            id,
        };
        menu.apply({
            spans: [
                {
                    node: {
                        type: "embed",
                        value: { object: child, layout: null, width: null },
                        depth: 0,
                    },
                },
            ],
        });

        // remove its card once the space refuses it
        const shows = (line: TextLine) => EMBEDDED.safeParse(line.value).data?.object.id === id;
        const key = present(editor.state.current().find(shows), "the created card's line").key;
        created.then(undefined, () => editor.state.removeAt(key));

        // enter it to write its title
        navigation?.enter(child);
    };

    return (
        <TextEditorMenuItem
            onSelect={(menu) => void add(menu)}
            textValue={title()}
            keywords={[object.name]}
        >
            <Show when={action.icon}>{(icon) => <Icon icon={icon()} />}</Show>
            {title()}
        </TextEditorMenuItem>
    );
}

/** Render the objects of the space a slash's search finds, embedding the chosen one as a block. */
function ObjectTextEmbeds(properties: {
    /** The identifier of the object whose text it is, which it never offers. */
    readonly id: string;
}): JSX.Element {
    // search for the text after the slash, once there is some, one more for the object itself
    const locale = useLocale();
    const menu = useTextEditorMenu();
    const search = () => (menu.typeahead.search() === "" ? undefined : menu.typeahead.search());
    const found = useSearch(search, { limit: EMBEDS + 1 });
    const choices = () =>
        (found.choices() ?? [])
            .filter((choice) => Subject.parse(choice.value).id !== properties.id)
            .slice(0, EMBEDS);

    return (
        <Show when={choices().length > 0}>
            <ListBoxGroup>
                <ListBoxGroupLabel>{locale().render(t.context("title")`Embed`)}</ListBoxGroupLabel>
                <For each={choices()}>
                    {(choice) => (
                        <TextEditorMenuItem
                            onSelect={(chosen) => embedChoice(chosen, choice)}
                            textValue={choice.title}
                        >
                            <ChoiceIcon choice={choice} />
                            {choice.title}
                        </TextEditorMenuItem>
                    )}
                </For>
            </ListBoxGroup>
        </Show>
    );
}

/** Render the objects of the space an @ finds by their text, inserting a mention of one. */
function ObjectTextMentions(properties: {
    /** The identifier of the object whose text it is, which it never offers. */
    readonly id: string;
}): JSX.Element {
    // search every searchable object of the space for the text after the @, one more for its own
    const locale = useLocale();
    const [search, setSearch] = createSignal<string | undefined>(undefined, { ownedWrite: true });
    const found = useSearch(search, { limit: MENTIONS + 1 });
    const choices = () =>
        (found.choices() ?? [])
            .filter((choice) => Subject.parse(choice.value).id !== properties.id)
            .slice(0, MENTIONS);

    return (
        <TextEditorMenu
            trigger="@"
            aria-label={locale().render(t.context("title")`Mentions`)}
            onSearch={setSearch}
        >
            <For each={choices()}>
                {(choice) => (
                    <TextEditorMenuItem
                        onSelect={(menu) => menu.choose(Mention.node(Subject.parse(choice.value)))}
                        textValue={choice.title}
                    >
                        <ChoiceIcon choice={choice} />
                        {choice.title}
                    </TextEditorMenuItem>
                )}
            </For>
        </TextEditorMenu>
    );
}

/** Embed a chosen object where the menu's trigger was. */
function embedChoice(menu: TextEditorMenuState, choice: Choice): void {
    const object = Subject.parse(choice.value);
    menu.apply({
        spans: [
            { node: { type: "embed", value: { object, layout: null, width: null }, depth: 0 } },
        ],
    });
}
