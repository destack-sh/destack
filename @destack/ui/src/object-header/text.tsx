import { t } from "@destack/locale";
import type { LogPosition } from "@destack/db";
import {
    type Choice,
    file,
    type MethodMessage,
    type ObjectFile,
    type ObjectType,
} from "@destack/object";
import { schema } from "@destack/schema";
import { Mention } from "@destack/object/markdown";
import { Subject } from "@destack/sync";
import {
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
    useTextEditor,
    useTextEditorMenu,
} from "../text-editor/index.ts";
import { ListBoxGroup, ListBoxGroupLabel } from "../list-box/index.ts";
import { createFilePicker } from "@destack/view/primitives/upload";
import { Icon } from "../icon/index.ts";
import { ObjectNavigationContext } from "../object-chip/index.ts";

/** The part of a new object's row the menu embeds: its identifier. */
const CREATED = schema.looseObject({ id: schema.string().min(1) });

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
                    {/* Offers */}

                    {/* Text, taking pasted and dropped files */}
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
                                <ObjectTextChild object={object} scope={properties.scope} id={id} />
                            </Show>
                            <TextEditorMenuBlocks />

                            {/* Files, in a type that takes them */}
                            <Show when={object.attaches(file)}>
                                <ObjectTextMedia object={object} scope={properties.scope} id={id} />
                            </Show>

                            {/* Objects the search finds, to embed */}
                            <ObjectTextEmbeds id={id} />
                        </TextEditorMenu>
                        <ObjectTextMentions id={id} />
                        <TextEditorBubble>
                            <TextEditorBubbleActions />
                        </TextEditorBubble>
                        <TextEditorHandle />
                    </Show>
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
    const send = useObjectTextFiles(properties);

    return (
        <TextEditorContent
            aria-label={properties["aria-label"]}
            placeholder={properties.placeholder}
            readonly={properties.readonly}
            {...(properties.object.attaches(file) ? { onFiles: send } : {})}
        />
    );
}

/** Render the Media items, which pick images or any files to send and embed. */
function ObjectTextMedia(properties: ObjectTextOwner): JSX.Element {
    // pick files after the menu closes, then send them
    const locale = useLocale();
    const send = useObjectTextFiles(properties);
    const pick = (menu: TextEditorMenuState, accept: string) => {
        menu.clear();
        const picker = createFilePicker({ accept, multiple: true });
        picker.selectFiles((chosen) => send(chosen.map((each) => each.file)));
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

/** Send files as files under an object, embedding each where it was asked for once it arrives. */
function useObjectTextFiles(properties: ObjectTextOwner): (files: readonly File[]) => void {
    // send through the file type's client, and embed in the open editor
    const client = useClient({ file });
    const editor = useTextEditor();

    return (files) => {
        // note where they were asked for, then send each file's bytes
        const asked = editor.state.edges.head;
        const sent = Promise.all(
            files.map((each) =>
                client.file
                    .upload(each, { name: each.name, type: each.type })
                    .done.then((content) => ({ content, name: each.name })),
            ),
        );

        // add each as a file under the object, then embed them all where they were asked for
        const added = sent.then(async (arrived) => {
            const embeds = await Promise.all(arrived.map((each) => add(each)));
            editor.state.insertAt(asked, embeds);
        });
        added.then(undefined, (error: unknown) => globalThis.reportError(error));
    };

    // add one file, answering the embed of it
    async function add(arrived: { readonly content: ObjectFile; readonly name: string }) {
        // create the file under the object
        const created = client.$mutation(
            {
                key: `${file.name}-create`,
                message: (which: MethodMessage) => file.message("create", which, file.amount(1)),
            },
            (mutation) =>
                mutation.call(file, "create", {
                    parent: {
                        packageId: properties.object.package.id,
                        type: properties.object.name,
                        id: properties.id,
                    },
                    content: arrived.content,
                    name: arrived.name,
                    description: "",
                }),
        );
        const { id } = CREATED.parse(await created.predicted);
        const object = { packageId: file.package.id, type: file.name, scope: properties.scope, id };

        return {
            node: { type: "embed", value: { object, layout: null, width: null }, depth: 0 },
        } as const;
    }
}

/** Render the item that adds an object under this one and embeds its card, such as New page. */
function ObjectTextChild(properties: ObjectTextOwner): JSX.Element {
    // create through the type's own method, under its action's title and icon
    const { object } = properties;
    const client = useClient({ child: object });
    const navigation = useContext(ObjectNavigationContext);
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
        // NOTE #Robustness: a refused create leaves its card behind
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
