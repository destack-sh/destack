import { argument, plural, t } from "@destack/locale";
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
} from "@destack/object";
import { comment } from "@destack/object";
import { present } from "@destack/schema";
import * as style from "@destack/style";
import { ObjectReference, ObjectTypeReference } from "@destack/sync";
import { space } from "@destack/theme/tokens.stylex";
import type { View } from "@destack/view/declare";
import {
    type Accessor,
    createMemo,
    For,
    type JSX,
    type LookupObject,
    place,
    Show,
    useAppearance,
    useLocale,
    useLocation,
    useActions,
    useClient,
    useContext,
    ObjectLookupContext,
    useObjects,
    useQuery,
    useSelection,
    untrack,
} from "@destack/view";
import { ChoiceIcon } from "../choice-icon/index.ts";
import { Button } from "../button/index.ts";
import { Icon } from "../icon/index.ts";
import { text } from "@destack/theme/text";
import { FieldSizeContext } from "../field/index.ts";
import { Header, HeaderIcon, HeaderTitle } from "../header/index.ts";
import { type ElementProperties, renderElement } from "../render/index.ts";
import {
    ObjectCustomProperties,
    ObjectFieldLabel,
    ObjectProperties,
    ObjectPropertiesTitle,
    ObjectPropertiesValues,
    ObjectPropertyAdd,
    ObjectPropertyLines,
} from "../object-properties/index.ts";
import { ObjectTag, ObjectTagRemove } from "../object-tags/index.ts";
import { ObjectActivity } from "../object-activity/index.ts";
import { ActionButton } from "../action/index.ts";
import { Cluster } from "../cluster/index.ts";
import { ObjectNavigationContext } from "../object-chip/index.ts";
import { LinkList, LinkListItem, LinkListItemTitle } from "../link-list/index.ts";
import { useObjectAppearance } from "../avatar/index.ts";
import { Dropzone, DropzoneOverlay, DropzoneTrigger } from "../dropzone/index.ts";
import { FileItem, FileItemGroup } from "../file-item/index.ts";
import { ObjectUploads } from "../object-upload/index.ts";
import { ObjectTitleInput } from "../object-header/index.ts";

/** The styles of an inspector. */
const styles = style.create({
    // line a lone add button's icon up with the labels, as a property's
    add: {
        alignSelf: "flex-start",
        marginInlineStart: `calc(-1 * ${space[2]})`,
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
        paddingBlock: space[4],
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
            {renderElement("div", "inspector", properties, [text.sm, styles.inspector])}
        </FieldSizeContext>
    );
}

/** Follow the objects a tab inspects by type: its selection, else those its location shows. */
export function useInspected(view: View): Accessor<readonly (readonly ObjectReference[])[]> {
    const selection = useSelection();
    const [location] = useLocation(view);

    return () => {
        // take the selection, else what the location shows
        const selected = selection.items();
        const inspected = selected.length > 0 ? selected : Object.values(location().objects);

        // group them by type, each type where its first object stands
        const groups = new Map<string, ObjectReference[]>();
        for (const reference of inspected) {
            const key = ObjectTypeReference.key(reference);
            groups.set(key, [...(groups.get(key) ?? []), reference]);
        }

        return [...groups.values()];
    };
}

/** Render the selection's header: its one object, else how many it holds, nothing while empty. */
export function InspectorHeader(): JSX.Element {
    // read the selected objects, the first of which titles the header alone
    const locale = useLocale();
    const selection = useSelection();
    const found = useObjects(() => selection.items());

    // count several by their one type's name, else as items
    const title = () => {
        // read how many there are, and of which types
        const count = selection.items().length;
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
        <Show when={selection.items().length > 0}>
            <Header>
                <Show
                    when={selection.items().length === 1 && found()[0]}
                    keyed
                    fallback={<HeaderTitle>{title()}</HeaderTitle>}
                >
                    {(object) => <InspectorTitle object={object} />}
                </Show>
            </Header>
        </Show>
    );
}

/** Render a found object's icon and title in a header. */
function InspectorTitle(properties: { readonly object: LookupObject }): JSX.Element {
    const appearance = useAppearance(properties.object.type);
    const shown = () => appearance(properties.object.row);

    return (
        <>
            {/* Icon, where its type shows one */}
            <Show when={shown().icon !== undefined && shown()} keyed>
                {(each) => (
                    <HeaderIcon>
                        <ChoiceIcon
                            choice={{
                                value: properties.object.row.id,
                                title: each.title,
                                icon: each.icon,
                                color: each.color,
                            }}
                        />
                    </HeaderIcon>
                )}
            </Show>
            <HeaderTitle>
                <ObjectTitleInput object={properties.object.type} row={properties.object.row} />
            </HeaderTitle>
        </>
    );
}

/** The properties of inspected objects of one type. */
export interface InspectorObjectProperties {
    /** The objects, one or several set together. */
    readonly references: readonly ObjectReference[];
    /** What the inspector shows of the objects. */
    readonly children: JSX.Element;
}

/** Render what the inspector shows of objects of one type, set through their place. */
export function InspectorObject(properties: InspectorObjectProperties): JSX.Element {
    // set one object as the current one, several as a selection
    const placed = () => {
        const [first] = properties.references;

        return properties.references.length === 1 && first !== undefined
            ? Place.current(first)
            : Place.selected(properties.references);
    };

    return (
        <div ref={place(placed)} {...style.attrs(styles.object)}>
            {properties.children}
        </div>
    );
}

/** Render the properties objects of one type declare, nothing once all are gone. */
export function InspectorProperties(properties: {
    /** The objects, one or several set together. */
    readonly references: readonly ObjectReference[];
}): JSX.Element {
    const found = useObjects(() => properties.references);

    return (
        <Show when={found().length > 0}>
            <InspectorPropertiesValues objects={found()} />

            {/* One object's tags, where its type takes them */}
            <Show
                when={
                    found().length === 1 && found()[0]?.type.attaches(tagging) === true
                        ? found()[0]
                        : undefined
                }
            >
                {(one) => <InspectorTags object={one()} />}
            </Show>

            {/* One object's files, where its type takes them */}
            <Show
                when={
                    found().length === 1 && found()[0]?.type.attaches(file) === true
                        ? found()[0]
                        : undefined
                }
            >
                {(one) => <InspectorFiles object={one()} />}
            </Show>
        </Show>
    );
}

/** Render the inspector a frame draws where its view declares none: the objects' properties. */
export function InspectorPanel(properties: { readonly view: View }): JSX.Element {
    const inspected = useInspected(properties.view);

    return (
        <>
            <InspectorHeader />
            <Inspector>
                {/* One group per type, kept across changes of its objects */}
                <For
                    each={inspected()}
                    keyed={(references) =>
                        ObjectTypeReference.key(present(references[0], "an inspected object"))
                    }
                >
                    {(references) => (
                        <InspectorObject references={references()}>
                            <InspectorProperties references={references()} />
                            <InspectorChildren references={references()} />
                            <InspectorBacklinks references={references()} />
                            <InspectorActivity references={references()} />
                        </InspectorObject>
                    )}
                </For>
            </Inspector>
        </>
    );
}

/** Render the properties found objects' type declares. */
function InspectorPropertiesValues(properties: {
    readonly objects: readonly LookupObject[];
}): JSX.Element {
    // read the objects' one type, then their rows
    const locale = useLocale();
    const type = createMemo(() => present(properties.objects[0], "an inspected object").type);
    const rows = () => properties.objects.map((object) => object.row);

    return (
        <ObjectProperties>
            <ObjectPropertiesTitle>
                {locale().render(t.context("title")`Properties`)}
            </ObjectPropertiesTitle>
            <ObjectPropertiesValues>
                <ObjectPropertyLines object={type()} rows={rows()} />
                <Show when={type().has(customizable) ? type() : undefined} keyed>
                    {(custom) => <ObjectCustomProperties object={custom} />}
                </Show>
            </ObjectPropertiesValues>
            <Show when={type().has(customizable) ? type() : undefined} keyed>
                {(custom) => <ObjectPropertyAdd object={custom} />}
            </Show>
        </ObjectProperties>
    );
}

/** Render the objects inside one object of a tree type, none without any. */
export function InspectorChildren(properties: {
    readonly references: readonly ObjectReference[];
}): JSX.Element {
    // find the one object, of a tree type
    const found = useObjects(() => properties.references);
    const one = () => {
        const [first] = found();

        return found().length === 1 && first?.type.tree !== undefined ? first : undefined;
    };

    return <Show when={one()}>{(object) => <InspectorChildrenOf object={object()} />}</Show>;
}

/** Render the objects whose parent is an object. */
function InspectorChildrenOf(properties: { readonly object: LookupObject }): JSX.Element {
    // read the objects under the object, in their type's order
    const locale = useLocale();
    const client = useClient({ object: untrack(() => properties.object.type) });
    const id = createMemo(() => properties.object.row.id);
    const children = useQuery(() =>
        client.object.findMany({
            where: { parent: { id: id() } },
            ...(properties.object.type.order === undefined
                ? {}
                : { orderBy: properties.object.type.order }),
        }),
    );

    return (
        <Show when={children().length > 0}>
            <ObjectProperties>
                <ObjectPropertiesTitle>
                    {locale().render(t.context("title")`Inside`)}
                </ObjectPropertiesTitle>
                <LinkList>
                    <For each={children()}>
                        {(child) => (
                            <InspectorItem
                                reference={ObjectReference.parse({
                                    ...properties.object.type.typeReference,
                                    scope: child["scope"],
                                    id: child["id"],
                                })}
                            />
                        )}
                    </For>
                </LinkList>
            </ObjectProperties>
        </Show>
    );
}

/** Render the objects linking to one object, none without any. */
export function InspectorBacklinks(properties: {
    readonly references: readonly ObjectReference[];
}): JSX.Element {
    // find the one object
    const found = useObjects(() => properties.references);
    const one = () => (found().length === 1 ? found()[0] : undefined);

    return <Show when={one()}>{(object) => <InspectorBacklinksOf object={object()} />}</Show>;
}

/** Render the parents of the links to an object, each once. */
function InspectorBacklinksOf(properties: { readonly object: LookupObject }): JSX.Element {
    // follow the links to the object, then read each linking object once
    const locale = useLocale();
    const client = useClient({ link });
    const links = useQuery(() =>
        client.link.findMany({
            where: {
                target: properties.object.type.reference(
                    properties.object.row.scope,
                    properties.object.row.id,
                ),
            },
        }),
    );
    const parents = () => {
        const all = links().map((each) => ObjectReference.parse(each.parent));

        return [...new Map(all.map((each) => [ObjectReference.key(each), each])).values()];
    };

    return (
        <Show when={parents().length > 0}>
            <ObjectProperties>
                <ObjectPropertiesTitle>
                    {locale().render(t.context("title")`Linked from`)}
                </ObjectPropertiesTitle>
                <LinkList>
                    <For each={parents()}>{(parent) => <InspectorItem reference={parent} />}</For>
                </LinkList>
            </ObjectProperties>
        </Show>
    );
}

/** Render an object as a row of its icon and title, linking its page, nothing unread. */
function InspectorItem(properties: { readonly reference: ObjectReference }): JSX.Element {
    // read how the object shows, and where it opens
    const appearance = useObjectAppearance(() => properties.reference);
    const navigation = useContext(ObjectNavigationContext);

    return (
        <Show when={appearance()}>
            {(shown) => (
                <LinkListItem
                    ref={place(() => Place.current(properties.reference))}
                    xstyle={text.chrome}
                    choice={Choice.object(properties.reference, shown())}
                >
                    <LinkListItemTitle link={navigation?.link(properties.reference)}>
                        {shown().title}
                    </LinkListItemTitle>
                </LinkListItem>
            )}
        </Show>
    );
}

/** Render one object's activity, where its type takes comments or is tracked. */
export function InspectorActivity(properties: {
    readonly references: readonly ObjectReference[];
}): JSX.Element {
    // find the one object, of a type with activity
    const found = useObjects(() => properties.references);
    const one = () => {
        const [first] = found();
        const hasActivity =
            first !== undefined && (first.type.attaches(comment) || first.type.has(tracked));

        return found().length === 1 && hasActivity ? first : undefined;
    };

    // title the section
    const locale = useLocale();

    return (
        <Show when={one()}>
            {(object) => (
                <ObjectProperties>
                    <ObjectPropertiesTitle>
                        {locale().render(t.context("title")`Activity`)}
                    </ObjectPropertiesTitle>
                    <ObjectActivity object={object().type} row={object().row} />
                </ObjectProperties>
            )}
        </Show>
    );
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

    return (
        <ObjectProperties>
            <ObjectPropertiesTitle>
                <ObjectFieldLabel object={properties.object.type} name="taggings" />
            </ObjectPropertiesTitle>
            <Cluster space="1" align="center">
                <For each={taggings()}>
                    {(one) => (
                        <Show when={one.tag}>
                            {(found) => (
                                <ObjectTag tag={found()}>
                                    <ObjectTagRemove
                                        object={properties.object.type}
                                        tag={found()}
                                    />
                                </ObjectTag>
                            )}
                        </Show>
                    )}
                </For>
                <ActionButton
                    action={tagging.action("create", properties.object.type)}
                    variant="quiet"
                    size="sm"
                    icon="plus"
                    isIconOnly={taggings().length > 0}
                    xstyle={taggings().length === 0 && styles.add}
                />
            </Cluster>
        </ObjectProperties>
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
        <ObjectProperties>
            <ObjectPropertiesTitle>
                {locale().capitalize(locale().render(file.title, { count: 2 }))}
            </ObjectPropertiesTitle>
            <Dropzone
                variant="plain"
                onFiles={(dropped) => uploads.send(dropped)}
                xstyle={styles.files}
            >
                {/* Files and uploads */}
                <Show when={files().length > 0 || uploads.list().length > 0}>
                    <FileItemGroup
                        ref={(each) => {
                            element = each;
                        }}
                        aria-label={locale().capitalize(locale().render(file.title, { count: 2 }))}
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
                        <For each={uploads.list()}>
                            {(entry) => (
                                <FileItem
                                    size="sm"
                                    file={entry.file}
                                    source={entry.file}
                                    upload={entry.upload}
                                    onRetry={() => uploads.retry(entry)}
                                    onRemove={() => uploads.remove(entry)}
                                />
                            )}
                        </For>
                    </FileItemGroup>
                </Show>

                {/* Add button */}
                <DropzoneTrigger
                    render={(attributes) => (
                        <Button {...attributes} variant="quiet" size="sm" xstyle={styles.add} />
                    )}
                >
                    <Icon icon="plus" />
                    {locale().render(t.context("action")`Add file`)}
                </DropzoneTrigger>
                <DropzoneOverlay />
            </Dropzone>
        </ObjectProperties>
    );
}
