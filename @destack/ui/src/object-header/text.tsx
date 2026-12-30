import { t } from "@destack/locale";
import { ViewErrored } from "../view-state/index.ts";
import { AsyncBoundary } from "../boundary/index.ts";
import { type LogPosition, Search } from "@destack/db";
import {
    Choice,
    comment,
    file,
    presence,
    type MethodMessage,
    type ObjectType,
    type TextLine,
} from "@destack/object";
import { present, schema } from "@destack/schema";
import * as style from "@destack/style";
import { space } from "@destack/theme/tokens.stylex";
import { Subject } from "@destack/sync";
import {
    createContext,
    For,
    type JSX,
    Show,
    untrack,
    useLocale,
    useSearch,
    useClient,
    useContext,
    useAction,
    useMount,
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
    TextEditorGlyphMenu,
    TextEditorMenu,
    TextEditorMenuBlocks,
    TextEditorMenuItem,
    TextEditorMenuItemTitle,
    type TextEditorMenuState,
    type TextEditorState,
    useTextEditor,
    useTextEditorMenu,
} from "../text-editor/index.ts";
import { ListBoxGroup, ListBoxGroupLabel } from "../list-box/index.ts";
import { createFilePicker } from "@destack/view/primitives/upload";
import { Icon } from "../icon/index.ts";
import { ObjectNavigationContext } from "../object-chip/index.ts";
import { FileItemGroup } from "../file-item/index.ts";
import { Prose } from "../prose/index.ts";
import { SkeletonText } from "../skeleton/index.ts";
import { ToolbarSeparator } from "../toolbar/index.ts";
import { type ObjectUpload, ObjectUploadItems, ObjectUploads } from "../object-upload/index.ts";
import { ObjectTextCommentButton, ObjectTextComments } from "./comment.tsx";
import { ObjectTextPresence } from "./presence.tsx";
import { ObjectMentionMenu } from "../object-mention/index.ts";
import { LineText } from "../line-text/index.ts";

/** The part of a new object's row the menu embeds: its identifier. */
const CREATED = schema.looseObject({ id: schema.string().min(1) });

/** The object an embed line shows. */
const EMBEDDED = schema.looseObject({ object: schema.looseObject({ id: schema.string() }) });

/** The most objects a slash offers to embed: half of what an @ offers. */
const EMBEDS = 4;

/** The most objects a slash searches, as those only naming it in their text drop out. */
const SEARCHED = 5 * EMBEDS;

/** The styles of an object's text. */
const styles = style.create({
    // move the others' carets and the comments with the text as it scrolls
    root: {
        position: "relative",
        display: "flex",
        flexDirection: "column",
        gap: space[5],
        minWidth: 0,
    },
    // one line, as the editor's empty content
    loading: {
        display: "grid",
        alignContent: "center",
        blockSize: "1lh",
    },
});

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
    /** What shows while the text is empty, such as "Add a description". */
    readonly placeholder: string;
    /** The log position to show the text at, read-only, the live text when absent. */
    readonly at?: LogPosition | undefined;
    /** Whether people only read the text, as a preview shows it. */
    readonly readonly?: boolean;
    /** Styles of the text, such as room to write on below it. */
    readonly xstyle?: style.Styles;
}

/** Edit an object's text field in place, live, or show it read-only as it stood at a position. */
export function ObjectText(properties: ObjectTextProperties): JSX.Element {
    // load the text without holding back the view around it
    return (
        <AsyncBoundary fallback={<ObjectTextLoading />} failure={ViewErrored}>
            <ObjectTextEditor {...properties} />
        </AsyncBoundary>
    );
}

/** Render the place of a loading text, as tall as an empty one. */
function ObjectTextLoading(): JSX.Element {
    return (
        <Prose xstyle={styles.loading}>
            <SkeletonText lines={1} />
        </Prose>
    );
}

/** Render an object's text in an editor once the text loads. */
function ObjectTextEditor(properties: ObjectTextProperties): JSX.Element {
    // follow the one object's text, which a new object renders anew
    const { object, id, field, at } = untrack(() => ({
        object: properties.object,
        id: properties.id,
        field: properties.field,
        at: properties.at,
    }));

    // show others' carets where the type takes presences and the view opens them
    const mount = useMount();
    const isPresent = () =>
        object.attaches(presence) && mount().relations.objects.some((type) => type.same(presence));

    // read it live, else as it stood
    const text = useTextField(object, id, field, {
        scope: () => properties.scope,
        ...(at === undefined ? {} : { at }),
    });
    const locale = useLocale();

    // let the person write and comment as their access lets them
    const reference = () => object.reference(properties.scope, id);
    const writer = object.updater([field]);
    const writing = useAction(() =>
        writer === undefined
            ? undefined
            : { action: writer, given: { id: reference() }, isFollowed: false },
    );
    const commenting = useAction(() => ({
        action: comment.action("create"),
        given: { parent: reference() },
        isFollowed: false,
    }));
    const isShown = () => at !== undefined || properties.readonly === true;
    const isReadonly = () => isShown() || writing.isPermitted() === false;
    const isCommentable = () =>
        !isShown() && object.attaches(comment) && commenting.isPermitted() === true;
    const label = object.field(field)?.label ?? field;

    return (
        // build an editor per opened buffer
        <Show when={text()} keyed>
            {(buffer) => (
                <div data-slot="object-text" {...style.attrs(styles.root)}>
                    <TextEditor text={buffer} kinds={TEXT_EDITOR_BLOCKS} marks={TEXT_EDITOR_MARKS}>
                        <ObjectTextUploadsProvider object={object} scope={properties.scope} id={id}>
                            {/* Text and uploads */}
                            <ObjectTextContent
                                object={object}
                                scope={properties.scope}
                                id={id}
                                aria-label={locale().capitalize(locale().render(label))}
                                placeholder={isReadonly() ? "" : properties.placeholder}
                                readonly={isReadonly()}
                                xstyle={properties.xstyle}
                            />

                            {/* Menus, bubble and handle */}
                            <Show when={!isReadonly()}>
                                <TextEditorMenu
                                    trigger="/"
                                    aria-label={locale().render(t.context("title")`Blocks`)}
                                >
                                    <TextEditorMenuBlocks />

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

                                    {/* Files, in a type that takes them */}
                                    <Show when={object.attaches(file)}>
                                        <ObjectTextMedia />
                                    </Show>

                                    {/* Objects the search finds, to embed */}
                                    <ObjectTextEmbeds id={id} />
                                </TextEditorMenu>
                                <ObjectMentionMenu
                                    object={object}
                                    scope={properties.scope}
                                    id={id}
                                />
                                <TextEditorGlyphMenu />
                                <TextEditorHandle />
                            </Show>

                            {/* What a selection takes: its marks, and a comment */}
                            <Show when={!isReadonly() || isCommentable()}>
                                <TextEditorBubble>
                                    <Show when={!isReadonly()}>
                                        <TextEditorBubbleActions />
                                    </Show>
                                    <Show when={!isReadonly() && isCommentable()}>
                                        <ToolbarSeparator />
                                    </Show>
                                    <Show when={isCommentable()}>
                                        <ObjectTextCommentButton />
                                    </Show>
                                </TextEditorBubble>
                            </Show>

                            {/* Threads on the text, in a type that takes comments */}
                            <Show when={!isShown() && object.attaches(comment)}>
                                <AsyncBoundary fallback={null}>
                                    <ObjectTextComments
                                        object={object}
                                        scope={properties.scope}
                                        id={id}
                                        field={field}
                                    />
                                </AsyncBoundary>
                            </Show>

                            {/* Others' carets, in a type that takes presences */}
                            <Show when={isPresent()}>
                                <ObjectTextPresence
                                    reference={object.reference(properties.scope, id)}
                                    field={field}
                                />
                            </Show>
                        </ObjectTextUploadsProvider>
                    </TextEditor>
                </div>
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

/** Render an object's text and send pasted and dropped files under the object. */
function ObjectTextContent(
    properties: ObjectTextOwner & {
        /** The text's accessible label. */
        readonly "aria-label": string;
        /** What shows while the text is empty. */
        readonly placeholder: string;
        /** Whether people only read the text. */
        readonly readonly: boolean;
        /** Styles of the text. */
        readonly xstyle: style.Styles;
    },
): JSX.Element {
    // embed dropped files at the caret
    const uploads = useObjectTextUploads();
    const editor = useTextEditor();
    const locale = useLocale();

    return (
        <>
            {/* Text */}
            <TextEditorContent
                aria-label={properties["aria-label"]}
                placeholder={properties.placeholder}
                readonly={properties.readonly}
                xstyle={properties.xstyle}
                {...(properties.object.attaches(file)
                    ? {
                          onFiles: (files: readonly File[]) =>
                              uploads.send(files, embedAtCaret(editor)),
                      }
                    : {})}
            />

            {/* Files on their way, each with its progress */}
            <Show when={uploads.list().length > 0}>
                <FileItemGroup aria-label={locale().render(t.context("label")`Uploads`)}>
                    <ObjectUploadItems uploads={uploads} />
                </FileItemGroup>
            </Show>
        </>
    );
}

/** Render the Media items that send and embed images or files. */
function ObjectTextMedia(): JSX.Element {
    // pick files after the menu closes, then send them
    const locale = useLocale();
    const uploads = useObjectTextUploads();
    const editor = useTextEditor();
    const pick = (menu: TextEditorMenuState, accept: string) => {
        menu.clear();
        const picker = createFilePicker({ accept, multiple: true });
        picker.selectFiles((chosen) =>
            uploads.send(
                chosen.map((each) => each.file),
                embedAtCaret(editor),
            ),
        );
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

/** Embed the file objects a batch adds where the caret is now. */
function embedAtCaret(editor: TextEditorState): ObjectUpload["land"] {
    const asked = editor.state.edges.head;

    return (landed) =>
        editor.state.insertAt(
            asked,
            landed.map(({ object }) => ({
                node: {
                    type: "embed",
                    value: { object, layout: null, width: null, align: "start" },
                    depth: 0,
                },
            })),
        );
}

/** The files the object text around sends, absent outside one. */
const ObjectTextUploadsContext = createContext<ObjectUploads | null>(null);

/** Give an object text's parts one owner of the files it sends. */
function ObjectTextUploadsProvider(
    properties: ObjectTextOwner & { readonly children: JSX.Element },
): JSX.Element {
    const owner = () => properties.object.reference(properties.scope, properties.id);
    const uploads = new ObjectUploads(owner, useClient({ file }));

    return (
        <ObjectTextUploadsContext value={uploads}>{properties.children}</ObjectTextUploadsContext>
    );
}

/** Read the uploads of the object text around. */
function useObjectTextUploads(): ObjectUploads {
    const uploads = useContext(ObjectTextUploadsContext);
    if (uploads === null) {
        throw new TypeError("an object text's parts need an object text around them");
    }

    return uploads;
}

/** Render the item adding and embedding a child object, such as New page. */
function ObjectTextChild(properties: ObjectTextOwner): JSX.Element {
    // create through the type's create method with its action's title and icon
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
                        value: { object: child, layout: null, width: null, align: "start" },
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

/** Render the space's objects a slash's search finds, embedding the chosen one. */
function ObjectTextEmbeds(properties: {
    /** The identifier of the text's object, never offered. */
    readonly id: string;
}): JSX.Element {
    // search for the text after the slash, keeping the objects found by more than their text
    const locale = useLocale();
    const menu = useTextEditorMenu();
    const search = () => (menu.typeahead.search() === "" ? undefined : menu.typeahead.search());
    const found = useSearch(search, { limit: SEARCHED });
    const choices = () => {
        const text = Search.of(search() ?? "");

        return (found.choices() ?? [])
            .filter(
                (choice) =>
                    Subject.parse(choice.value).id !== properties.id &&
                    Choice.isNamed(choice, text),
            )
            .slice(0, EMBEDS);
    };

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
                            <TextEditorMenuItemTitle>
                                <LineText text={choice.title} />
                            </TextEditorMenuItemTitle>
                        </TextEditorMenuItem>
                    )}
                </For>
            </ListBoxGroup>
        </Show>
    );
}

/** Embed a chosen object where the menu's trigger was. */
function embedChoice(menu: TextEditorMenuState, choice: Choice): void {
    const object = Subject.parse(choice.value);
    menu.apply({
        spans: [
            {
                node: {
                    type: "embed",
                    value: { object, layout: null, width: null, align: "start" },
                    depth: 0,
                },
            },
        ],
    });
}
