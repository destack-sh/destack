import { argument, plural, t } from "@destack/locale";
import { AsyncBoundary } from "../boundary/index.ts";
import {
    Choice,
    customizable,
    file,
    link,
    ObjectFile,
    Place,
    tag,
    tagging,
    tracked,
    type ObjectType,
} from "@destack/object";
import { comment } from "@destack/object";
import { present } from "@destack/schema";
import * as style from "@destack/style";
import { ObjectReference, ObjectTypeReference } from "@destack/sync";
import { icon, size, space } from "@destack/theme/tokens.stylex";
import {
    type Accessor,
    createMemo,
    createUniqueId,
    For,
    type JSX,
    LOADING_DELAY,
    useAction,
    type LookupObject,
    ObjectLookupContext,
    place,
    Show,
    untrack,
    useActions,
    useAppearance,
    useClient,
    useContext,
    useLocale,
    useLocationState,
    useObjectAppearance,
    useObjects,
    useQuery,
    useDocument,
    useLocation,
    useSelection,
} from "@destack/view";
import { ObjectRowIcon, ObjectRowTitle } from "../avatar/index.ts";
import { Button } from "../button/index.ts";
import { Icon } from "../icon/index.ts";
import { text } from "@destack/theme/text";
import { FieldSizeContext } from "../field/index.ts";
import { FrameHeader } from "../frame/index.ts";
import { HeaderIcon, HeaderTitle } from "../header/index.ts";
import {
    contentOr,
    type ElementProperties,
    mergeProperties,
    renderElement,
} from "../render/index.ts";
import {
    ObjectCustomProperties,
    ObjectFieldLabel,
    ObjectProperties,
    ObjectPropertiesHeader,
    ObjectPropertiesTitle,
    ObjectPropertiesValues,
    ObjectPropertyAdd,
    ObjectPropertyLines,
} from "../object-properties/index.ts";
import { ObjectTag, ObjectTagRemove } from "../object-tags/index.ts";
import { Sortable, SortableContainer, SortableItem, type SortableMove } from "../sortable/index.ts";
import { ObjectActivity } from "../object-activity/index.ts";
import { ActionButton } from "../action/index.ts";
import {
    ObjectReactionButton,
    ObjectReactionProvider,
    ObjectReactions,
} from "../reaction/index.ts";
import { Cluster } from "../cluster/index.ts";
import { ObjectNavigationContext } from "../object-chip/index.ts";
import {
    LinkList,
    LinkListItem,
    LinkListItemTitle,
    ObjectLinkItems,
    useObjectLinks,
} from "../link-list/index.ts";
import { Dropzone, DropzoneOverlay, DropzoneTrigger } from "../dropzone/index.ts";
import { FileItem, FileItemGroup } from "../file-item/index.ts";
import { ObjectUploadItems, ObjectUploads } from "../object-upload/index.ts";
import { ObjectIconInput, ObjectTitleInput } from "../object-header/index.ts";
import { GlyphPickerTrigger } from "../glyph-picker/index.ts";
import { LineText } from "../line-text/index.ts";
import { ObjectTypeLink } from "../object-type/index.ts";
import { Empty, EmptyHeader, EmptyMedia, EmptyTitle } from "../empty/index.ts";
import { useFrame } from "../frame/context.ts";
import { InspectorList } from "./list.tsx";
import { contentMarker } from "../card/marker.stylex.ts";

/** The styles of an inspector. */
const styles = style.create({
    // line the button's glyph up with an icon alone
    headerIcon: {
        margin: `calc((${icon.base} - ${size[2]}) / 2)`,
    },
    // space the files from the add button, as a group's rows from its title
    files: {
        display: "flex",
        flexDirection: "column",
        gap: space[2],
    },
    inspector: {
        display: "flex",
        flexDirection: "column",
        flexGrow: 1,
        minBlockSize: 0,
        overflowY: "auto",
        gap: space[6],
        paddingBlockStart: space[3],
        paddingBlockEnd: space[4],
        // set its content at the pane's inset, under its header's first glyph
        paddingInline: `calc(${space[2]} + ${space.rowInset})`,
    },
    // stack an object's groups of properties as the inspector stacks its objects
    object: {
        display: "flex",
        flexDirection: "column",
        gap: space[6],
    },
});

/** The properties of an inspector's parts, the native element's attributes included. */
export type InspectorElementProperties = Omit<JSX.HTMLAttributes<HTMLDivElement>, "class"> &
    ElementProperties;

/** Render an inspector: the objects a tab inspects, below each other. */
export function Inspector(properties: InspectorElementProperties): JSX.Element {
    // set its fields and text small, as a dense sheet of properties
    return (
        <FieldSizeContext value="sm">
            {renderElement("div", "inspector", properties, [
                contentMarker,
                text.sm,
                styles.inspector,
            ])}
        </FieldSizeContext>
    );
}

/** Render the header of an inspector's objects. */
export function InspectorHeader(properties: {
    /** The objects. */
    readonly objects: readonly ObjectReference[];
}): JSX.Element {
    // read the objects
    const locale = useLocale();
    const found = useObjects(() => properties.objects);

    // count several by their one type's name, else as items
    const title = () => {
        // read how many there are, and of which types
        const count = properties.objects.length;
        const types = new Set(found().map((object) => object.type));
        const [type] = types;
        const items = t`${plural(argument("count"), { one: "# item", other: "# items" })}`;

        return locale().render(
            types.size === 1 && type !== undefined
                ? type.amount(count)
                : { ...items, values: { count } },
        );
    };

    return (
        <FrameHeader>
            {/* One object's title, kept while its row changes */}
            <For
                each={properties.objects.length === 1 ? found() : []}
                keyed={(object) => object.row.id}
                fallback={<HeaderTitle>{title()}</HeaderTitle>}
            >
                {(object) => <InspectorTitle object={object()} />}
            </For>
        </FrameHeader>
    );
}

/** Render the type of the objects at the end of their first title. */
export function InspectorType(properties: {
    /** The type. */
    readonly object: ObjectType;
}): JSX.Element {
    return <ObjectTypeLink object={properties.object} />;
}

/** Render a found object's icon and title in a header. */
export function InspectorTitle(properties: {
    /** The object. */
    readonly object: LookupObject;
}): JSX.Element {
    // read its type, which stays while its row changes
    const type = untrack(() => properties.object.type);
    const appearance = useAppearance(type);

    // draw the icon
    const { icon: glyph } = type.presentation;
    const field = glyph !== undefined && "field" in glyph ? glyph.field : undefined;
    const isIconStored = () => field !== undefined && properties.object.row[field] != null;
    const drawn = () => <ObjectRowIcon object={type} row={properties.object.row} />;

    return (
        <>
            {/* Icon, where it has one */}
            <Show when={appearance(properties.object.row).icon !== undefined}>
                <HeaderIcon>
                    <Show
                        when={
                            isIconStored() &&
                            type.titleReference(properties.object.row) === undefined
                        }
                        fallback={drawn()}
                    >
                        <ObjectIconInput object={type} row={properties.object.row}>
                            <GlyphPickerTrigger xstyle={styles.headerIcon} />
                        </ObjectIconInput>
                    </Show>
                </HeaderIcon>
            </Show>

            {/* Title, set here unless another object titles it */}
            <HeaderTitle>
                <Show
                    when={type.titleReference(properties.object.row)}
                    fallback={<ObjectTitleInput object={type} row={properties.object.row} />}
                >
                    <ObjectRowTitle object={type} row={properties.object.row} />
                </Show>
            </HeaderTitle>

            {/* Reaction button */}
            <InspectorReaction object={properties.object}>
                {(reference) => <ObjectReactionButton reference={reference} isFirst />}
            </InspectorReaction>
        </>
    );
}

/** Render the reactions to an object without its page. */
function InspectorReaction(properties: {
    /** The object. */
    readonly object: LookupObject;
    /** What shows them. */
    readonly children: (reference: ObjectReference) => JSX.Element;
}): JSX.Element {
    // compare the object with those of the page's route
    const { state } = useLocationState();
    const reference = createMemo(
        () => {
            const { type, row } = properties.object;

            return type.reference(row.scope, row.id);
        },
        { equals: (one, other) => ObjectReference.isSame(one, other) },
    );
    const isOnPage = () =>
        Object.values(state().objects).some((each) => ObjectReference.isSame(each, reference()));

    return (
        <Show when={isOnPage() ? undefined : reference()} keyed>
            {(shown) => (
                <ObjectReactionProvider object={properties.object.type} ids={[shown.id]}>
                    {properties.children(shown)}
                </ObjectReactionProvider>
            )}
        </Show>
    );
}

/** The properties of an inspector's objects of one type. */
export interface InspectorObjectProperties {
    /** The objects, one or several set together. */
    readonly objects: readonly ObjectReference[];
    /** What the inspector shows of the objects. */
    readonly children: JSX.Element;
}

/** Render what the inspector shows of objects of one type, set through their place. */
export function InspectorObject(properties: InspectorObjectProperties): JSX.Element {
    return (
        <div ref={place(() => Place.objects(properties.objects))} {...style.attrs(styles.object)}>
            {properties.children}
        </div>
    );
}

/** Render a section of one object, which loads and fails by itself, new for each object. */
function InspectorSection(properties: {
    /** The object, none where the section does not show. */
    readonly object: LookupObject | undefined;
    /** The section, which follows changes of the object's row. */
    readonly children: (object: Accessor<LookupObject>) => JSX.Element;
}): JSX.Element {
    const objects = () => (properties.object === undefined ? [] : [properties.object]);

    return (
        <For each={objects()} keyed={(object) => object.row.id}>
            {(object) => (
                <AsyncBoundary delay={LOADING_DELAY}>{properties.children(object)}</AsyncBoundary>
            )}
        </For>
    );
}

/** Render the properties objects of one type declare, nothing once all are gone. */
export function InspectorProperties(properties: {
    /** The objects, one or several set together. */
    readonly objects: readonly ObjectReference[];
    /** The properties, a line for each the type declares when absent. */
    readonly children?: JSX.Element;
}): JSX.Element {
    // find the objects, and the one whose type takes another, such as tags
    const found = useObjects(() => properties.objects);
    const { state } = useLocationState();
    const isDetailed = () =>
        properties.objects.length === 1 &&
        ObjectReference.isSame(properties.objects[0], state().details ?? undefined);
    const attached = (type: ObjectType): LookupObject | undefined => {
        const [first] = found();

        return found().length === 1 && first?.type.attaches(type) === true ? first : undefined;
    };

    return (
        <Show when={found().length > 0}>
            {/* Reactions */}
            <For each={found().length === 1 ? found() : []} keyed={(object) => object.row.id}>
                {(object) => (
                    <InspectorReaction object={object()}>
                        {(reference) => <ObjectReactions reference={reference} />}
                    </InspectorReaction>
                )}
            </For>

            {/* The properties, hidden while the page shows them */}
            <Show when={!isDetailed()}>
                {contentOr(properties, () => (
                    <InspectorPropertiesValues objects={found()} />
                ))}
            </Show>

            {/* One object's tags and files, where its type takes them */}
            <InspectorSection object={attached(tagging)}>
                {(one) => <InspectorTags object={one()} />}
            </InspectorSection>
            <InspectorSection object={attached(file)}>
                {(one) => <InspectorFiles object={one()} />}
            </InspectorSection>
        </Show>
    );
}

/** Render every section the type of some objects has, from its properties to its activity. */
export function InspectorSections(properties: {
    /** The objects, one or several set together. */
    readonly objects: readonly ObjectReference[];
}): JSX.Element {
    return (
        <>
            <InspectorProperties objects={properties.objects} />
            <InspectorChildren objects={properties.objects} />
            <InspectorLinks objects={properties.objects} />
            <InspectorActivity objects={properties.objects} />
        </>
    );
}

/** Render an inspector of the selection, else of the page's object or list. */
export function InspectorPanel(properties: {
    /** The content for the objects of each type, by default all their sections. */
    readonly children?: (
        objects: Accessor<readonly ObjectReference[]>,
        type: ObjectTypeReference,
    ) => JSX.Element;
    /** The content on a page without an object and a list, by default a line. */
    readonly fallback?: JSX.Element;
}): JSX.Element {
    // read the selection, else the page's object
    const selection = useSelection();
    const document = useDocument();
    const objects = () => {
        const { object } = document();

        return selection.items().length > 0 || object === null ? selection.items() : [object];
    };

    // group the objects by type, each type where its first object stands
    const groups = () => [
        ...Map.groupBy(objects(), (each) => ObjectTypeReference.key(each)).values(),
    ];

    return (
        <AsyncBoundary>
            <Show
                when={objects().length > 0}
                fallback={
                    <Show
                        when={document().list !== null}
                        fallback={
                            <InspectorPage>
                                {contentOr({ children: properties.fallback }, () => (
                                    <InspectorEmpty />
                                ))}
                            </InspectorPage>
                        }
                    >
                        <InspectorList />
                    </Show>
                }
            >
                <InspectorHeader objects={objects()} />
                <Inspector>
                    {/* Group of each type */}
                    <For
                        each={groups()}
                        keyed={(group) =>
                            ObjectTypeReference.key(present(group[0], "an object of the inspector"))
                        }
                    >
                        {(group) => {
                            const type = untrack(() =>
                                present(group()[0], "an object of the inspector"),
                            );

                            return (
                                <InspectorObject objects={group()}>
                                    {properties.children?.(group, type) ?? (
                                        <InspectorSections objects={group()} />
                                    )}
                                </InspectorObject>
                            );
                        }}
                    </For>
                </Inspector>
            </Show>
        </AsyncBoundary>
    );
}

/** Render the inspector of a page, once the page needs no object or list. */
function InspectorPage(properties: { readonly children: JSX.Element }): JSX.Element {
    const [location] = useLocation(useFrame());
    const isPending = () => {
        const { route } = location();

        return route.collection !== null || route.types.length > 0;
    };

    return <Show when={!isPending()}>{properties.children}</Show>;
}

/** Render an inspector without a selection. */
export function InspectorEmpty(): JSX.Element {
    const locale = useLocale();

    return (
        <Empty status="complete">
            <EmptyHeader>
                <EmptyMedia variant="icon">
                    <Icon icon="mouse-pointer-2" />
                </EmptyMedia>
                <EmptyTitle>{locale().render(t.context("title")`Nothing selected`)}</EmptyTitle>
            </EmptyHeader>
        </Empty>
    );
}

/** Render the properties found objects' type declares. */
function InspectorPropertiesValues(properties: {
    readonly objects: readonly LookupObject[];
}): JSX.Element {
    // read the objects' one type, then their rows
    const locale = useLocale();
    const type = createMemo(
        () => present(properties.objects[0], "an object of the inspector").type,
    );
    const rows = () => properties.objects.map((object) => object.row);

    return (
        <ObjectProperties>
            <ObjectPropertiesHeader>
                <ObjectPropertiesTitle>
                    {locale().render(t.context("title")`Properties`)}
                </ObjectPropertiesTitle>
                <InspectorType object={type()} />
            </ObjectPropertiesHeader>
            {/* The type's own properties */}
            <ObjectPropertiesValues>
                <ObjectPropertyLines object={type()} rows={rows()} />
            </ObjectPropertiesValues>

            {/* The properties people add, each by its name */}
            <Show when={type().has(customizable) ? type() : undefined} keyed>
                {(custom) => (
                    <>
                        <ObjectCustomProperties object={custom} />
                        <ObjectPropertyAdd object={custom} />
                    </>
                )}
            </Show>
        </ObjectProperties>
    );
}

/** Render the objects inside one object of a tree type, none without any. */
export function InspectorChildren(properties: {
    readonly objects: readonly ObjectReference[];
}): JSX.Element {
    // find the one object, of a tree type
    const found = useObjects(() => properties.objects);
    const one = () => {
        const [first] = found();

        return found().length === 1 && first?.type.tree !== undefined ? first : undefined;
    };

    return (
        <InspectorSection object={one()}>
            {(object) => <InspectorChildrenOf object={object()} />}
        </InspectorSection>
    );
}

/** Render the objects whose parent is an object, under their type's plural title. */
function InspectorChildrenOf(properties: { readonly object: LookupObject }): JSX.Element {
    // read the objects under the object, in their type's order
    const locale = useLocale();
    const client = useClient({ object: untrack(() => properties.object.type) });
    const id = createMemo(() => properties.object.row.id);
    const type = untrack(() => properties.object.type);
    const children = useQuery(() =>
        client.object.findMany({
            where: { parent: { id: id() } },
            ...(properties.object.type.order === undefined
                ? {}
                : { orderBy: properties.object.type.order }),
        }),
    );

    // move a dragged object after its new sibling by the type's move
    const actions = useActions();
    const move = type.movement();
    const sorting = createUniqueId();
    let element: HTMLElement | undefined;
    const reorder = (moved: SortableMove) => {
        const action = present(move, `the move of '${type.name}'`);
        const scope = properties.object.row.scope;
        actions.start(action, element ?? null, {
            ...action.on([type.reference(scope, moved.id)]),
            parent: type.reference(scope, id()),
            ...action.pick({ after: moved.previous ?? null }),
        });
    };

    return (
        <Show when={children().length > 0}>
            <ObjectProperties>
                <ObjectPropertiesTitle>
                    {locale().capitalize(
                        locale().render(properties.object.type.declared.title, { count: 2 }),
                    )}
                </ObjectPropertiesTitle>
                <Sortable onMove={reorder}>
                    <SortableContainer
                        id={sorting}
                        accepts={[sorting]}
                        render={(attributes) => (
                            <LinkList
                                {...mergeProperties(attributes, {
                                    ref: (each: HTMLElement) => (element = each),
                                })}
                            />
                        )}
                    >
                        <For each={children()}>
                            {(child) => {
                                const reference = ObjectReference.parse({
                                    ...type.typeReference,
                                    scope: child["scope"],
                                    id: child["id"],
                                });

                                return (
                                    <SortableItem
                                        id={reference.id}
                                        type={sorting}
                                        disabled={move === undefined}
                                        activator="item"
                                        sensors={["pointer"]}
                                    >
                                        <InspectorItem reference={reference} />
                                    </SortableItem>
                                );
                            }}
                        </For>
                    </SortableContainer>
                </Sortable>
            </ObjectProperties>
        </Show>
    );
}

/** Render one object's links both ways, with a row adding more where its type takes links. */
export function InspectorLinks(properties: {
    readonly objects: readonly ObjectReference[];
}): JSX.Element {
    // find the one object
    const found = useObjects(() => properties.objects);
    const one = () => (found().length === 1 ? found()[0] : undefined);

    return (
        <InspectorSection object={one()}>
            {(object) => <InspectorLinksOf object={object()} />}
        </InspectorSection>
    );
}

/** Render an object's links, shown once it has some or its type takes them. */
function InspectorLinksOf(properties: { readonly object: LookupObject }): JSX.Element {
    // follow the object's links, and whether its type takes more
    const locale = useLocale();
    const links = useObjectLinks(() =>
        properties.object.type.reference(properties.object.row.scope, properties.object.row.id),
    );
    const isAdding = useAddPermission(link, () => properties.object);

    return (
        <Show when={links().length > 0 || isAdding()}>
            <ObjectProperties>
                <ObjectPropertiesTitle>
                    {locale().capitalize(locale().render(link.title, { count: 2 }))}
                </ObjectPropertiesTitle>
                <Show when={links().length > 0}>
                    <LinkList>
                        <ObjectLinkItems links={links()} />
                    </LinkList>
                </Show>

                {/* Add a link */}
                <Show when={isAdding()}>
                    <ActionButton
                        action={link.action("create", properties.object.type)}
                        variant="quiet"
                        icon="link"
                    />
                </Show>
            </ObjectProperties>
        </Show>
    );
}

/** Render an object as a row of its icon and title, linking its page, nothing unread. */
export function InspectorItem(properties: { readonly reference: ObjectReference }): JSX.Element {
    // read how the object shows, and where it opens
    const appearance = useObjectAppearance(() => properties.reference);
    const navigation = useContext(ObjectNavigationContext);

    return (
        <Show when={appearance()}>
            {(shown) => (
                <LinkListItem
                    ref={place(() => Place.current(properties.reference))}
                    xstyle={text.sm}
                    choice={Choice.object(properties.reference, shown())}
                >
                    <LinkListItemTitle link={navigation?.link(properties.reference)}>
                        <LineText text={shown().title} />
                    </LinkListItemTitle>
                </LinkListItem>
            )}
        </Show>
    );
}

/** Render the activity of one object. */
export function InspectorActivity(properties: {
    readonly objects: readonly ObjectReference[];
}): JSX.Element {
    // find the one object, of a type with activity
    const found = useObjects(() => properties.objects);
    const one = () => {
        const [first] = found();
        const hasActivity =
            first !== undefined && (first.type.attaches(comment) || first.type.has(tracked));

        return found().length === 1 && hasActivity ? first : undefined;
    };

    // title the section
    const locale = useLocale();

    return (
        <InspectorSection object={one()}>
            {(object) => (
                <ObjectProperties>
                    <ObjectPropertiesTitle>
                        {locale().render(t.context("title")`Activity`)}
                    </ObjectPropertiesTitle>
                    <ObjectActivity object={object().type} row={object().row} />
                </ObjectProperties>
            )}
        </InspectorSection>
    );
}

/** Follow whether the person may add an object of a type to an object. */
function useAddPermission(added: ObjectType, read: () => LookupObject): () => boolean {
    const adding = useAction(() => {
        const { type, row } = read();

        return {
            action: added.action("create"),
            given: { parent: type.reference(row.scope, row.id) },
            isFollowed: false,
        };
    });

    return () => adding.isPermitted() === true;
}

/** Render one object's tags, with a button to add one. */
function InspectorTags(properties: { readonly object: LookupObject }): JSX.Element {
    // follow the object's taggings with their tags
    const client = useClient({ tagging, tag });
    const taggings = useQuery(() =>
        client.tagging.findMany({
            where: { parent: { id: properties.object.row.id } },
            with: { tag: true },
        }),
    );
    const isAdding = useAddPermission(tagging, () => properties.object);

    return (
        <Show when={taggings().length > 0 || isAdding()}>
            <ObjectProperties>
                <ObjectPropertiesTitle>
                    <ObjectFieldLabel object={properties.object.type} name="taggings" />
                </ObjectPropertiesTitle>
                <Show
                    when={taggings().length > 0}
                    fallback={
                        <ActionButton
                            action={tagging.action("create", properties.object.type)}
                            variant="quiet"
                            icon="tag"
                        />
                    }
                >
                    <Cluster space="1" align="center">
                        <For each={taggings()}>
                            {(one) => (
                                <Show when={one.tag}>
                                    {(found) => (
                                        <ObjectTag tag={found()}>
                                            <ObjectTagRemove
                                                object={properties.object.type}
                                                tagging={one}
                                            />
                                        </ObjectTag>
                                    )}
                                </Show>
                            )}
                        </For>
                        <ActionButton
                            action={tagging.action("create", properties.object.type)}
                            variant="quiet"
                            icon="tag"
                            isIconOnly
                        />
                    </Cluster>
                </Show>
            </ObjectProperties>
        </Show>
    );
}

/** Render an object's files and a zone sending more. */
function InspectorFiles(properties: { readonly object: LookupObject }): JSX.Element {
    // follow the object's files
    const locale = useLocale();
    const actions = useActions();
    const lookup = present(useContext(ObjectLookupContext), "the object lookup of a mounted view");
    const client = useClient({ file });
    const files = useQuery(() =>
        client.file.findMany({ where: { parent: { id: properties.object.row.id } } }),
    );

    // send dropped files under the object
    const owner = () =>
        properties.object.type.reference(properties.object.row.scope, properties.object.row.id);
    const uploads = new ObjectUploads(owner, client);
    const isAdding = useAddPermission(file, () => properties.object);

    // delete a file through the attached delete
    let element: HTMLDivElement | undefined;
    const remove = (reference: ObjectReference) => {
        const { type, row } = properties.object;
        const action = file.action("delete", type);
        actions.start(action, element ?? null, {
            [type.plural]: [type.reference(row.scope, row.id)],
            [file.name]: reference,
        });
    };

    return (
        <Show when={files().length > 0 || isAdding()}>
            <ObjectProperties>
                <ObjectPropertiesTitle>
                    {locale().capitalize(locale().render(file.title, { count: 2 }))}
                </ObjectPropertiesTitle>
                <Dropzone
                    variant="plain"
                    disabled={!isAdding()}
                    onFiles={(dropped) => uploads.send(dropped)}
                    xstyle={styles.files}
                >
                    {/* Files and uploads */}
                    <Show when={files().length > 0 || uploads.list().length > 0}>
                        <FileItemGroup
                            ref={(each) => {
                                element = each;
                            }}
                            aria-label={locale().capitalize(
                                locale().render(file.title, { count: 2 }),
                            )}
                        >
                            <For each={files()}>
                                {(one) => {
                                    const reference = file.reference(one.scope, one.id);
                                    const content = ObjectFile.parse(one.content);

                                    return (
                                        <FileItem
                                            size="sm"
                                            file={{
                                                name: one.name,
                                                size: content.size,
                                                type: content.type,
                                            }}
                                            source={lookup.address(
                                                { type: file, row: one },
                                                "content",
                                                content,
                                            )}
                                            reference={reference}
                                            onRemove={() => remove(reference)}
                                        />
                                    );
                                }}
                            </For>
                            <ObjectUploadItems uploads={uploads} size="sm" />
                        </FileItemGroup>
                    </Show>

                    {/* Add button */}
                    <Show when={isAdding()}>
                        <DropzoneTrigger
                            render={(attributes) => <Button {...attributes} variant="quiet" />}
                        >
                            <Icon icon="paperclip" />
                            {locale().render(t.context("action")`Add file`)}
                        </DropzoneTrigger>
                    </Show>
                    <DropzoneOverlay />
                </Dropzone>
            </ObjectProperties>
        </Show>
    );
}
