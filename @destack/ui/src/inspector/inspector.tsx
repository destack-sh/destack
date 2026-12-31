import { argument, plural, t } from "@destack/locale";
import { AsyncBoundary } from "../boundary/index.ts";
import {
    type Action,
    Choice,
    file,
    link,
    ObjectFile,
    ObjectRow,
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
import { color, icon, size, space, weight } from "@destack/theme/tokens.stylex";
import {
    type Accessor,
    createDeferred,
    createMemo,
    createUniqueId,
    onCleanup,
    For,
    type JSX,
    useAction,
    type LookupObject,
    ObjectLookupContext,
    place,
    Show,
    untrack,
    useActions,
    useClient,
    useContext,
    useLocale,
    useLocationState,
    useObject,
    useObjectAppearance,
    useObjects,
    useQuery,
    useDocument,
    useSelection,
} from "@destack/view";
import { ObjectRowIcon, useTitleReference } from "../avatar/index.ts";
import { text } from "@destack/theme/text";
import { FieldSizeContext } from "../field/index.ts";
import { FrameHeader } from "../frame/index.ts";
import { HeaderActions, HeaderIcon, HeaderTitle } from "../header/index.ts";
import { order } from "../panel/order.stylex.ts";
import { PanelSection } from "../panel/section.tsx";
import { InspectorRowsContext } from "./field.tsx";
import { contentOr, type ElementProperties, renderElement } from "../render/index.ts";
import { ObjectDetailLines, ObjectSectionList } from "../object-properties/index.ts";
import { ObjectTag, ObjectTagRemove } from "../object-tags/index.ts";
import {
    type ObjectActivityOthers,
    type ObjectActivityProperties,
    ObjectActivityTimeline,
    useObjectActivity,
} from "../object-activity/index.ts";
import { ToggleGroup, ToggleGroupItem } from "../toggle-group/index.ts";
import { ActionButton, ActionMenuButton } from "../action/index.ts";
import { Cluster } from "../cluster/index.ts";
import { ObjectNavigationContext } from "../object-chip/index.ts";
import {
    LinkList,
    LinkListItem,
    LinkListItemTitle,
    ObjectLinkItems,
    useObjectLinks,
} from "../link-list/index.ts";
import { Dropzone, DropzoneOverlay, useDropzone } from "../dropzone/index.ts";
import {
    FileItem,
    FileItemActions,
    FileItemContent,
    FileItemGroup,
    FileItemMedia,
    FileItemOpen,
    FileItemTitle,
} from "../file-item/index.ts";
import { addFiles, ObjectUploadItems, ObjectUploads } from "../object-upload/index.ts";
import {
    ObjectIconInput,
    ObjectItemTitle,
    ObjectTitleInput,
    ObjectItemEditor,
    ObjectItemEditorContext,
} from "../object-header/index.ts";
import { GlyphPickerTrigger } from "../glyph-picker/index.ts";
import { LineText } from "../line-text/index.ts";
import { ObjectTypeLink } from "../object-type/index.ts";
import {
    InspectorList,
    InspectorListHeader,
    InspectorListSections,
    useInspectorList,
} from "./list.tsx";
import { contentMarker } from "../card/marker.stylex.ts";
import { touchLines } from "../position/index.ts";

/** The styles of an inspector. */
const styles = style.create({
    // line the button's glyph up with an icon alone
    headerIcon: {
        margin: `calc((${icon.base} - ${size[2]}) / 2)`,
    },
    inspector: {
        display: "flex",
        flexDirection: "column",
        flexGrow: 1,
        minBlockSize: 0,
        overflowY: "auto",
        gap: space[4],
        paddingBlockStart: space[3],
        paddingBlockEnd: space[4],
        // set its content at the pane's inset, under its header's first glyph
        paddingInline: `calc(${space[2]} + ${space.rowInset})`,
    },
    // stand in the middle of the pane
    empty: {
        display: "flex",
        flexGrow: 1,
        alignItems: "center",
        justifyContent: "center",
        color: color.mutedForeground,
    },
    // stack an object's groups of properties as the inspector stacks its objects
    object: {
        display: "flex",
        flexDirection: "column",
    },
    // space the activity as the sections above it
    activity: {
        order: order.activity,
        display: "flex",
        flexDirection: "column",
        // scroll with the panel at its full height
        flexShrink: 0,
        marginBlockStart: space[4],
    },
    // wrap its controls below the heading in a narrow pane
    header: {
        display: "flex",
        flexWrap: "wrap",
        alignItems: "center",
        columnGap: space[2],
        minHeight: size[1],
    },
    // line the icon up with those of the sections above
    end: {
        marginInlineEnd: `calc(-1 * ${space[1]})`,
    },
    // read as the quiet buttons beside it
    add: {
        color: color.mutedForeground,
        fontWeight: weight.regular,
    },
    heading: {
        flexGrow: 1,
        margin: 0,
        fontWeight: weight.regular,
    },
    // line the last word up with the pane's content
    filter: {
        marginInlineEnd: `calc(-1 * ${space.controlSm})`,
    },
    // leave the zone's box to its section
    zone: {
        display: "contents",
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
                touchLines,
                styles.inspector,
            ])}
        </FieldSizeContext>
    );
}

/** Render the header of an inspector's objects: their title, type and menu. */
export function InspectorHeader(properties: {
    /** The objects. */
    readonly objects: readonly ObjectReference[];
    /** What ends the header, the menu of the objects by default. */
    readonly children?: JSX.Element;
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

    // read the one type of the objects
    const type = createMemo(() => {
        const [first, ...rest] = found();

        return rest.every((each) => each.type === first?.type) ? first?.type : undefined;
    });

    // find the object titling a single one, such as an embedded file
    const titling = useTitleReference(() => {
        const [first, ...rest] = found();

        return first === undefined || rest.length > 0
            ? undefined
            : { object: first.type, row: first.row };
    });

    // build the toggles anew for other objects, as the title is
    const key = () => properties.objects.map((object) => object.id).join(" ");

    return (
        <FrameHeader ref={place(() => Place.objects(properties.objects))}>
            {/* One object's title, kept while its row changes */}
            <For
                each={properties.objects.length === 1 ? found() : []}
                keyed={(object) => object.row.id}
                fallback={<HeaderTitle>{title()}</HeaderTitle>}
            >
                {(object) => <InspectorTitle object={object()} />}
            </For>

            {/* Type, toggles and menu */}
            <HeaderActions>
                <Show when={type()}>
                    {(one) => <InspectorType object={one()} reference={titling()} />}
                </Show>
                <For each={[key()]}>
                    {() => (
                        <>
                            {contentOr(properties, () => (
                                <ActionMenuButton />
                            ))}
                        </>
                    )}
                </For>
            </HeaderActions>
        </FrameHeader>
    );
}

/** Render the type of an inspector's objects, or of the object titling a single one. */
function InspectorType(properties: {
    /** The type of the objects. */
    readonly object: ObjectType;
    /** The object titling a single one. */
    readonly reference: ObjectReference | undefined;
}): JSX.Element {
    const found = useObject(() => properties.reference);

    return (
        <Show when={properties.reference} fallback={<ObjectTypeLink object={properties.object} />}>
            <AsyncBoundary fallback={null}>
                <ObjectTypeLink object={found()?.type ?? properties.object} />
            </AsyncBoundary>
        </Show>
    );
}

/** Render a found object's icon and title in a header. */
export function InspectorTitle(properties: {
    /** The object. */
    readonly object: LookupObject;
}): JSX.Element {
    // read its type, which stays while its row changes
    const type = untrack(() => properties.object.type);

    // draw the icon
    const { icon: glyph } = type.presentation;
    const field = glyph !== undefined && "field" in glyph ? glyph.field : undefined;
    const isIconStored = () => field !== undefined && properties.object.row[field] != null;
    const drawn = () => <ObjectRowIcon object={type} row={properties.object.row} />;

    return (
        <>
            {/* Icon or picture */}
            <HeaderIcon>
                <Show
                    when={
                        isIconStored() && type.titleReference(properties.object.row) === undefined
                    }
                    fallback={drawn()}
                >
                    <ObjectIconInput object={type} row={properties.object.row}>
                        <GlyphPickerTrigger xstyle={styles.headerIcon} />
                    </ObjectIconInput>
                </Show>
            </HeaderIcon>

            {/* Title, its own or that of the object titling it */}
            <HeaderTitle>
                <ObjectTitleInput object={type} row={properties.object.row} />
            </HeaderTitle>
        </>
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
    // follow the objects' rows for the fields
    const found = useObjects(() => properties.objects);
    const rows = () => found().map((object) => object.row);

    return (
        <InspectorRowsContext value={rows}>
            <div
                ref={place(() => Place.objects(properties.objects))}
                {...style.attrs(styles.object)}
            >
                <ObjectSectionList
                    object={found()[0]?.type}
                    rows={rows()}
                    of={properties.objects.map((each) => each.id).join(" ")}
                >
                    {properties.children}
                </ObjectSectionList>
            </div>
        </InspectorRowsContext>
    );
}

/** Render a section of one object, which may stay empty and loads by itself, new for each. */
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
                <AsyncBoundary fallback={null}>{properties.children(object)}</AsyncBoundary>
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
            {/* The properties, hidden while the page shows them */}
            <Show when={!isDetailed()}>
                {contentOr(properties, () => (
                    <InspectorDetail objects={found()} />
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
    /** What ends the header for objects of one type, their menu by default. */
    readonly header?: (type: ObjectTypeReference) => JSX.Element;
    /** The sections of a list of one type, its counts, tags and last changes by default. */
    readonly list?: (type: ObjectType) => JSX.Element;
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

    // read the one type of the objects, none for several
    const shared = createMemo(() => (groups().length === 1 ? groups()[0]?.[0] : undefined), {
        equals: (one, other) =>
            (one && ObjectTypeReference.key(one)) === (other && ObjectTypeReference.key(other)),
    });

    return (
        <AsyncBoundary>
            <Show
                when={objects().length > 0}
                fallback={
                    <Show
                        when={document().list}
                        fallback={
                            <InspectorPage>
                                {properties.fallback ?? <InspectorEmpty />}
                            </InspectorPage>
                        }
                    >
                        <InspectorList>
                            <InspectorListHeader />
                            <InspectorListContent>{properties.list}</InspectorListContent>
                        </InspectorList>
                    </Show>
                }
            >
                <InspectorHeader objects={objects()}>
                    <Show when={shared()} keyed fallback={<ActionMenuButton />}>
                        {(one) => properties.header?.(one) ?? <ActionMenuButton />}
                    </Show>
                </InspectorHeader>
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

/** Render the sections that a panel gives its list, else all of them. */
function InspectorListContent(properties: {
    /** The sections of a list of one type, absent for all. */
    readonly children?: ((type: ObjectType) => JSX.Element) | undefined;
}): JSX.Element {
    const { object } = useInspectorList();

    return <>{properties.children?.(object) ?? <InspectorListSections />}</>;
}

/** Render the inspector of a page without an object, once the page settles without a list. */
function InspectorPage(properties: { readonly children: JSX.Element }): JSX.Element {
    const document = useDocument();

    return <Show when={document().list === null}>{properties.children}</Show>;
}

/** Render an inspector without a selection. */
export function InspectorEmpty(): JSX.Element {
    const locale = useLocale();

    return (
        <div data-slot="inspector-empty" {...style.attrs(text.sm, styles.empty)}>
            {locale().render(t.context("title")`Nothing selected`)}
        </div>
    );
}

/** Render the properties of some objects of one type. */
function InspectorDetail(properties: { readonly objects: readonly LookupObject[] }): JSX.Element {
    const type = createMemo(
        () => present(properties.objects[0], "an object of the inspector").type,
    );

    return (
        <ObjectDetailLines object={type()} rows={properties.objects.map((object) => object.row)} />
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
    const links = useObjectLinks(() =>
        properties.object.type.reference(properties.object.row.scope, properties.object.row.id),
    );
    const isAdding = useAddPermission(link, () => properties.object);

    return (
        <PanelSection
            label={{ ...link.title, values: { count: 2 } }}
            icon="link"
            add={isAdding() ? link.action("create", properties.object.type) : null}
            when={links().length > 0}
        >
            <LinkList>
                <ObjectLinkItems links={links()} />
            </LinkList>
        </PanelSection>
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
    /** The objects, one of which shows its activity. */
    readonly objects: readonly ObjectReference[];
    /** What else a person adds to it, beside a comment. */
    readonly add?: Action;
    /** The selected objects in it, whose threads alone show, absent for the whole object. */
    readonly selected?: readonly ObjectReference[];
    /** What else happened to it, beside its comments and changes. */
    readonly others?: ObjectActivityOthers;
}): JSX.Element {
    // find the one object, of a type with activity
    const found = useObjects(() => properties.objects);
    const one = () => {
        const [first] = found();
        const hasActivity =
            first !== undefined && (first.type.attaches(comment) || first.type.has(tracked));

        return found().length === 1 && hasActivity ? first : undefined;
    };

    return (
        <InspectorSection object={one()}>
            {(object) => (
                <InspectorActivityOf
                    object={object().type}
                    row={object().row}
                    add={properties.add}
                    selected={properties.selected}
                    others={properties.others}
                />
            )}
        </InspectorSection>
    );
}

/** Render an object's activity under a heading, which filters it once there is some. */
function InspectorActivityOf(
    properties: ObjectActivityProperties & {
        /** What else a person adds to it, beside a comment. */
        readonly add: Action | undefined;
    },
): JSX.Element {
    // follow the activity
    const locale = useLocale();
    const id = createUniqueId();
    const activity = useObjectActivity(properties);

    return (
        <section aria-labelledby={id} {...style.attrs(styles.activity)}>
            {/* Heading */}
            <div {...style.attrs(styles.header)}>
                <h3 id={id} {...style.attrs(text.sm, styles.heading)}>
                    {locale().render(t.context("title")`Activity`)}
                </h3>

                {/* Filter, whose failure shows below */}
                <AsyncBoundary fallback={null} failure={() => null}>
                    <Show when={activity.isFilterable()}>
                        <ToggleGroup
                            variant="plain"
                            size="sm"
                            xstyle={styles.filter}
                            disallowEmptySelection
                            aria-label={locale().render(t.context("title")`Activity`)}
                            value={activity.filter()}
                            onValueChange={(value) =>
                                activity.setFilter(value === "comments" ? "comments" : "all")
                            }
                        >
                            <ToggleGroupItem value="all">
                                {locale().render(t.context("option")`All`)}
                            </ToggleGroupItem>
                            <ToggleGroupItem value="comments">
                                {locale().render(t.context("option")`Comments`)}
                            </ToggleGroupItem>
                        </ToggleGroup>
                    </Show>
                </AsyncBoundary>

                {/* Button to add */}
                <Show when={properties.add} keyed>
                    {(add) => (
                        <ActionButton
                            action={add}
                            icon="plus"
                            variant="ghost"
                            size="sm"
                            isIconOnly
                            xstyle={styles.end}
                        />
                    )}
                </Show>
            </div>

            {/* Comments and changes */}
            <ObjectActivityTimeline
                object={properties.object}
                row={properties.row}
                selected={properties.selected}
                activity={activity}
            />
        </section>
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
        <PanelSection
            label={{ ...tag.title, values: { count: 2 } }}
            icon="tag"
            add={isAdding() ? tagging.action("create", properties.object.type) : null}
            when={taggings().length > 0}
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
            </Cluster>
        </PanelSection>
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

    // add none until the permission is known
    const isAdding = createDeferred(
        useAddPermission(file, () => properties.object),
        { loadingValue: false },
    );

    // edit the title of a file in its item
    const editor = new ObjectItemEditor((target) => {
        const item = target.closest<HTMLElement>("[data-slot=file-item]");
        const row = files().find(({ id }) => id === item?.dataset["file"]);

        return row === undefined ? undefined : { object: file, row: ObjectRow.of(row) };
    });

    // delete a file through the attached delete
    let element: HTMLDivElement | undefined;
    const removalOf = (reference: ObjectReference) => {
        const { type, row } = properties.object;

        return {
            action: file.action("delete", type),
            given: {
                [type.plural]: [type.reference(row.scope, row.id)],
                [file.name]: reference,
            },
            isFollowed: false,
        };
    };
    const remove = (reference: ObjectReference) => {
        const { action, given } = removalOf(reference);
        actions.start(action, element ?? null, given);
    };

    return (
        <Dropzone
            variant="plain"
            disabled={!isAdding()}
            onFiles={(dropped) => uploads.send(dropped)}
            xstyle={styles.zone}
        >
            <InspectorFilePicker />
            <PanelSection
                label={{ ...file.title, values: { count: 2 } }}
                icon="paperclip"
                add={isAdding() ? addFiles : null}
                when={files().length > 0 || uploads.list().length > 0}
            >
                <ObjectItemEditorContext value={editor}>
                    <FileItemGroup
                        ref={(each: HTMLDivElement) => {
                            element = each;
                            editor.reference(each);
                        }}
                        aria-label={locale().capitalize(locale().render(file.title, { count: 2 }))}
                    >
                        <For each={files()} keyed={({ id }) => id}>
                            {(one) => {
                                // refer to the file
                                const reference = untrack(() =>
                                    file.reference(one().scope, one().id),
                                );
                                const content = () => ObjectFile.parse(one().content);

                                // remove none until the permission is known
                                const removing = useAction(() => removalOf(reference));
                                const isRemovable = createDeferred(
                                    () => removing.isPermitted() === true,
                                    { loadingValue: false },
                                );

                                return (
                                    <FileItem
                                        size="sm"
                                        file={{
                                            name: one().name,
                                            size: content().size,
                                            type: content().type,
                                        }}
                                        source={lookup.address(
                                            { type: file, row: one() },
                                            "content",
                                            content(),
                                        )}
                                        reference={reference}
                                        data-file={reference.id}
                                        onRemove={
                                            isRemovable() ? () => remove(reference) : undefined
                                        }
                                    >
                                        <FileItemOpen />
                                        <FileItemMedia />
                                        <FileItemContent>
                                            <FileItemTitle>
                                                <ObjectItemTitle
                                                    object={file}
                                                    row={ObjectRow.of(one())}
                                                />
                                            </FileItemTitle>
                                        </FileItemContent>
                                        <FileItemActions />
                                    </FileItem>
                                );
                            }}
                        </For>
                        <ObjectUploadItems uploads={uploads} size="sm" />
                    </FileItemGroup>
                </ObjectItemEditorContext>
                <DropzoneOverlay />
            </PanelSection>
        </Dropzone>
    );
}

/** Open the picker of the zone around when a person adds files. */
function InspectorFilePicker(): null {
    // open the picker by the action
    const zone = useDropzone();
    const actions = useActions();
    onCleanup(
        actions.handle(addFiles, {
            isEnabled: () => !zone.isDisabled,
            run: () => zone.choose(),
        }),
    );

    return null;
}
