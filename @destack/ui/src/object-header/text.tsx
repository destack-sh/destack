import { argument, t } from "@destack/locale";
import { principal } from "@destack/access";
import { type LogPosition, Search } from "@destack/db";
import {
    type Choice,
    comment,
    file,
    presence,
    type MethodMessage,
    type ObjectType,
    relationship,
    type TextLine,
} from "@destack/object";
import { JsonValue, present, schema } from "@destack/schema";
import { Mention } from "@destack/object/markdown";
import { ObjectReference, ObjectTypeReference, Subject } from "@destack/sync";
import {
    createContext,
    createMemo,
    createSignal,
    For,
    type JSX,
    Show,
    untrack,
    useActions,
    useLocale,
    usePrincipals,
    useSubjects,
    useSearch,
    useClient,
    useQuery,
    useContext,
    useMount,
    useTextField,
} from "@destack/view";
import { ChoiceIcon } from "../choice-icon/index.ts";
import { useToast } from "../toast/index.ts";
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
    TextEditorMenuItemDescription,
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
import { ToolbarSeparator } from "../toolbar/index.ts";
import { type ObjectUpload, ObjectUploadItems, ObjectUploads } from "../object-upload/index.ts";
import { ObjectTextCommentButton, ObjectTextComments } from "./comment.tsx";
import { ObjectTextPresence } from "./presence.tsx";

/** The part of a new object's row the menu embeds: its identifier. */
const CREATED = schema.looseObject({ id: schema.string().min(1) });

/** The object an embed line shows. */
const EMBEDDED = schema.looseObject({ object: schema.looseObject({ id: schema.string() }) });

/** The most objects an @ offers: as many as a short list shows without scrolling. */
const MENTIONS = 8;

/** The most objects a slash offers to embed: half of what an @ offers. */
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
    const isReadonly = () => at !== undefined || properties.readonly === true;
    const label = object.field(field)?.label ?? field;

    return (
        // build an editor per opened buffer
        <Show when={text()} keyed>
            {(buffer) => (
                <TextEditor text={buffer} kinds={TEXT_EDITOR_BLOCKS} marks={TEXT_EDITOR_MARKS}>
                    <ObjectTextUploadsProvider object={object} scope={properties.scope} id={id}>
                        {/* Text and uploads */}
                        <ObjectTextContent
                            object={object}
                            scope={properties.scope}
                            id={id}
                            aria-label={locale().capitalize(locale().render(label))}
                            placeholder={properties.placeholder}
                            readonly={isReadonly()}
                        />

                        {/* Menus, bubble and handle */}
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
                            <ObjectTextMentions object={object} scope={properties.scope} id={id} />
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

                        {/* Others' carets, in a type that takes presences */}
                        <Show when={isPresent()}>
                            <ObjectTextPresence
                                reference={object.reference(properties.scope, id)}
                                field={field}
                            />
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

/** Render an object's text and send pasted and dropped files under the object. */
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
    // search for the text after the slash, one extra row for the own object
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

/** Render the people and objects the text after an @ finds, mentioning one. */
function ObjectTextMentions(properties: {
    /** The text's object type. */
    readonly object: ObjectType;
    /** The text's object scope. */
    readonly scope: string;
    /** The identifier of the text's object, never offered. */
    readonly id: string;
}): JSX.Element {
    // list the people of the person's spaces
    const locale = useLocale();
    const [search, setSearch] = createSignal<string | undefined>(undefined, { ownedWrite: true });
    const principals = usePrincipals();
    const everyone = createMemo(principals);

    // read who reads this object
    const readers = useSubjects(
        () => properties.object.reference(properties.scope, properties.id),
        () => "read",
    );
    const isReader = (choice: Choice) => {
        // count a group as a reader, as its notices check each member
        const subject = Subject.parse(choice.value);
        const keys = new Set(readers().map((each) => ObjectReference.key(each)));

        return subject.relation !== undefined || keys.has(ObjectReference.key(subject));
    };

    // offer to share with a mentioned person without access
    const actions = useActions();
    const toaster = useToast();
    const client = useClient({ relationship });
    const isManaged = useQuery(() =>
        client.relationship.check({
            object: properties.object.reference(properties.scope, properties.id),
            permission: "manage",
        }),
    );
    const offer = (choice: Choice) => {
        // name the person who cannot see the object
        const subject = Subject.parse(choice.value);
        const title = locale().render(t.context("title")`${argument("name")} can't see this`, {
            name: choice.title,
        });

        // grant the viewer role, where the person manages the object
        const target = properties.object.reference(properties.scope, properties.id);
        const share = () =>
            actions.start(
                properties.object.action("grant"),
                null,
                JsonValue.object({ target, relation: "viewer", subject }),
            );
        const isShared = properties.object.roles !== undefined && isManaged();
        toaster.info(
            title,
            isShared
                ? { action: { label: locale().render(t.context("action")`Share`), onClick: share } }
                : {},
        );
    };

    // match principals of one type by title
    const matching = (kind: string) => {
        const typed = search();
        const text = Search.of(typed ?? "");

        return typed === undefined
            ? []
            : everyone()
                  .filter((choice) => Subject.parse(choice.value).type === kind)
                  .filter((choice) => text.isIn([choice.title]))
                  .slice(0, MENTIONS);
    };

    // list people, then agents, then groups
    const sections = () => [
        {
            title: locale().render(t.context("title")`People`),
            choices: matching(principal.user.name),
        },
        {
            title: locale().render(t.context("title")`Agents`),
            choices: matching(principal.agent.name),
        },
        {
            title: locale().render(t.context("title")`Groups`),
            choices: matching(principal.group.name),
        },
    ];

    // group the found objects by type
    const found = useSearch(search, { limit: MENTIONS + 1 });
    const objects = () =>
        Map.groupBy(
            (found.choices() ?? [])
                .filter((choice) => Subject.parse(choice.value).id !== properties.id)
                .slice(0, MENTIONS),
            (choice) => ObjectTypeReference.key(Subject.parse(choice.value)),
        );

    return (
        <TextEditorMenu
            trigger="@"
            aria-label={locale().render(t.context("title")`Mentions`)}
            onSearch={setSearch}
        >
            {/* People, agents and groups */}
            <For each={sections().filter((section) => section.choices.length > 0)}>
                {(section) => (
                    <ListBoxGroup>
                        <ListBoxGroupLabel>{section.title}</ListBoxGroupLabel>
                        <For each={section.choices}>
                            {(choice) => (
                                <ObjectTextMention
                                    choice={choice}
                                    isReader={isReader(choice)}
                                    onChoose={() => {
                                        // offer to share with a principal without access
                                        if (!isReader(choice)) {
                                            offer(choice);
                                        }
                                    }}
                                />
                            )}
                        </For>
                    </ListBoxGroup>
                )}
            </For>

            {/* Objects by type */}
            <For each={[...objects()]}>
                {([, choices]) => (
                    <ListBoxGroup>
                        <ListBoxGroupLabel>{choices[0]?.typePlural}</ListBoxGroupLabel>
                        <For each={choices}>
                            {(choice) => <ObjectTextMention choice={choice} isReader />}
                        </For>
                    </ListBoxGroup>
                )}
            </For>
        </TextEditorMenu>
    );
}

/** Render one @ menu item. */
function ObjectTextMention(properties: {
    /** The person or object. */
    readonly choice: Choice;
    /** Whether the principal reads the text's object. */
    readonly isReader: boolean;
    /** Run after the mention is in the text. */
    readonly onChoose?: () => void;
}): JSX.Element {
    const choice = () => properties.choice;
    const locale = useLocale();

    return (
        <TextEditorMenuItem
            onSelect={(menu) => {
                menu.choose(Mention.node(Subject.parse(choice().value)));
                properties.onChoose?.();
            }}
            textValue={choice().title}
        >
            <ChoiceIcon choice={choice()} />
            {choice().title}
            <TextEditorMenuItemDescription>
                {properties.isReader
                    ? choice().identifier
                    : locale().render(t.context("label")`No access`)}
            </TextEditorMenuItemDescription>
        </TextEditorMenuItem>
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
