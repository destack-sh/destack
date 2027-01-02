import { t } from "@destack/locale";
import { ObjectAppearance, type ObjectType, Place } from "@destack/object";
import type { schema } from "@destack/schema";
import * as style from "@destack/style";
import { media } from "@destack/style/media.stylex";
import { color, motion, space } from "@destack/theme/tokens.stylex";
import { ObjectReference } from "@destack/sync";
import {
    type Accessor,
    createMemo,
    type JSX,
    LayoutCatalog,
    PeekNavigation,
    place,
    placeAt,
    Show,
    useLink,
    useContext,
    useEnvironment,
    useLocale,
    useLocation,
    useObject,
    untrack,
    type ViewLocation,
} from "@destack/view";
import { useInstallation } from "@destack/view/frame";
import type { View } from "@destack/view/declare";
import { useObjectDraggable } from "../drag/index.ts";
import { ObjectRowIcon, ObjectTitle } from "../avatar/index.ts";
import { AsyncBoundary } from "../boundary/index.ts";
import { PageTitleContext } from "../page/index.ts";
import { Glyph } from "../glyph/index.ts";
import {
    ObjectChip,
    ObjectChipIcon,
    ObjectChipPreview,
    ObjectChipTitle,
    ObjectChipTrigger,
} from "../object-chip/index.ts";
import { ObjectTitleInput } from "../object-header/index.ts";
import { ObjectLayoutTitle } from "../object-layout/phase.tsx";
import { icons } from "../icon/icons.stylex.ts";
import { mergeProperties } from "../render/index.ts";
import {
    BreadcrumbBack,
    BreadcrumbEllipsis,
    BreadcrumbItem,
    BreadcrumbLink,
    BreadcrumbPage,
    BreadcrumbSeparator,
} from "./breadcrumb.tsx";

/** The styles of an object's steps. */
const styles = style.create({
    // size the app's glyph as the trail's icons, in the step's color
    glyph: {
        width: "1em",
        height: "1em",
        fontSize: icons.size,
        color: "inherit",
    },
    // stand the icon and the identifier beside the title
    page: {
        display: "flex",
        alignItems: "center",
        gap: space[1],
    },
    icon: {
        display: "inline-flex",
        flexShrink: 0,
    },
    // show the whole title while a person edits it, so without `truncate`
    title: {
        minWidth: 0,
        overflow: { default: "hidden", ":focus-within": "clip" },
        textOverflow: { default: "ellipsis", ":focus-within": "clip" },
    },
    // let a press drag the step until the person edits the title
    editable: {
        cursor: "text",
        pointerEvents: { default: "none", ":focus-within": "auto" },
    },
    // fade the icon and the title out, but not for screen readers
    fading: {
        transitionProperty: "opacity",
        transitionDuration: motion.durationShort,
        transitionTimingFunction: motion.easingStandard,
    },
    faded: {
        opacity: 0,
        pointerEvents: "none",
    },
    identifier: {
        color: color.mutedForeground,
        marginInlineEnd: space[1],
    },
    // lay an object out as the other steps
    step: {
        alignItems: "center",
        gap: space[1],
        maxWidth: "none",
        color: { default: "inherit", ":hover": { default: null, [media.hover]: color.foreground } },
        textDecorationLine: "none",
    },
});

/** The properties of an object's trail. */
export interface ObjectTrailProperties<State extends schema.Object> {
    /** The view whose routes the trail links to. */
    readonly view: View<State>;
    /** The object the trail leads to. */
    readonly reference: ObjectReference;
    /** The layout of the list, the first by default. */
    readonly layout?: string | undefined;
}

/** Render an object's trail in a breadcrumb: the steps before it, then its title to rename. */
export function ObjectTrail<State extends schema.Object>(
    properties: ObjectTrailProperties<State>,
): JSX.Element {
    // show the steps all at once, without holding back the view around them
    return (
        <AsyncBoundary fallback={null}>
            <ObjectTrailSteps
                view={properties.view}
                reference={properties.reference}
                layout={properties.layout}
            />
        </AsyncBoundary>
    );
}

/** Render the steps before an object, then its title. */
function ObjectTrailSteps<State extends schema.Object>(
    properties: ObjectTrailProperties<State>,
): JSX.Element {
    // read where the page shows its title
    const title = useContext(PageTitleContext);
    const placement = () => title?.placement() ?? "beside";

    // read the identifier of a numbered type, such as TSK-12
    const found = useObject(() => properties.reference);
    const list = useTrailList(properties.view, () => found()?.type);
    const identifier = () => {
        const object = found();

        return object !== undefined && object.type.isIdentified
            ? ObjectAppearance.identifier(object.type, object.row)
            : undefined;
    };

    return (
        <>
            {/* The steps above, or a back arrow */}
            <Show
                when={placement() === "beside"}
                fallback={
                    <ObjectTrailBack view={properties.view} reference={properties.reference} />
                }
            >
                <Show
                    when={list()}
                    fallback={
                        <ObjectTrailParents
                            view={properties.view}
                            reference={properties.reference}
                            layout={properties.layout}
                        />
                    }
                >
                    {(opened) => (
                        <Show
                            when={opened().location.route === properties.view.start()}
                            fallback={
                                <>
                                    <ObjectTrailStart>
                                        <ObjectTrailInstallation view={properties.view} />
                                    </ObjectTrailStart>
                                    <ObjectTrailList view={properties.view} list={opened()} />
                                </>
                            }
                        >
                            <ObjectTrailStart>
                                <ObjectTrailList view={properties.view} list={opened()} />
                            </ObjectTrailStart>
                        </Show>
                    )}
                </Show>
            </Show>

            {/* The object, whose title a click edits */}
            <BreadcrumbItem>
                <BreadcrumbPage
                    onClick={editTitle}
                    data-title={placement()}
                    ref={place(() => Place.current(properties.reference))}
                    {...useObjectDraggable()}
                    xstyle={styles.page}
                >
                    {/* Icon */}
                    <Show when={found()}>
                        {(object) => (
                            <span
                                {...style.attrs(
                                    styles.icon,
                                    styles.fading,
                                    placement() === "below" && styles.faded,
                                )}
                            >
                                <ObjectRowIcon object={object().type} row={object().row} />
                            </span>
                        )}
                    </Show>

                    {/* Identifier */}
                    <Show when={identifier()}>
                        {(shown) => <span {...style.attrs(styles.identifier)}>{shown()}</span>}
                    </Show>

                    {/* Title: an input once the object is read */}
                    <span
                        {...style.attrs(
                            styles.title,
                            styles.editable,
                            styles.fading,
                            placement() === "below" && styles.faded,
                        )}
                    >
                        <Show
                            when={found()}
                            fallback={<ObjectTitle reference={properties.reference} />}
                        >
                            {(object) => (
                                <ObjectTitleInput object={object().type} row={object().row} />
                            )}
                        </Show>
                    </span>
                </BreadcrumbPage>
            </BreadcrumbItem>
        </>
    );
}

/** Edit the title of a clicked step, from the letter under the pointer. */
function editTitle({ clientX, clientY, currentTarget }: MouseEvent): void {
    // leave a read-only title, and one being edited to the browser
    const step = currentTarget instanceof HTMLElement ? currentTarget : null;
    const title = step?.querySelector<HTMLElement>("[contenteditable]") ?? null;
    if (title === null || title === document.activeElement) {
        return;
    }

    // focus the title, which lets the pointer reach the letters
    title.focus();
    const caret = document.caretPositionFromPoint(clientX, clientY);
    if (caret !== null && title.contains(caret.offsetNode)) {
        document.getSelection()?.collapse(caret.offsetNode, caret.offset);
    }
}

/** Render the steps before an object: its readable parents, else the app and its type's list. */
function ObjectTrailParents<State extends schema.Object>(
    properties: ObjectTrailProperties<State>,
): JSX.Element {
    // read the object and its parent
    const { found, parent } = useTrailParent(() => properties.reference);

    // leave the list out beside the list itself
    const isPeeked = useEnvironment().navigation instanceof PeekNavigation;

    return (
        <Show when={found()}>
            {(object) => (
                <Show
                    when={parent()}
                    fallback={
                        <Show when={!isPeeked}>
                            <ObjectTrailStart>
                                <ObjectTrailInstallation view={properties.view} />
                            </ObjectTrailStart>
                            <ObjectTrailListing
                                view={properties.view}
                                type={object().type}
                                layout={properties.layout}
                            />
                        </Show>
                    }
                >
                    {(shown) => (
                        <>
                            <ObjectTrailParents view={properties.view} reference={shown()} />
                            <ObjectTrailLink view={properties.view} reference={shown()} />
                        </>
                    )}
                </Show>
            )}
        </Show>
    );
}

/** The list that the person opened an object from. */
interface TrailList<State extends schema.Object> {
    /** The type of its objects. */
    readonly type: ObjectType;
    /** Where the view shows the list. */
    readonly location: ViewLocation<State>;
}

/** Render a link to the list that the person opened an object from. */
function ObjectTrailList<State extends schema.Object>(properties: {
    /** The view whose list the step links to. */
    readonly view: View<State>;
    /** The list. */
    readonly list: TrailList<State>;
}): JSX.Element {
    // title the list as its page does
    const link = useLink(properties.view);
    const catalog = new LayoutCatalog(untrack(() => properties.list.type));
    const query = {
        catalog,
        name: () => catalog.shown(properties.list.location.query.layout).name,
        phase: () => properties.list.location.query.phase,
    };

    return (
        <>
            <BreadcrumbItem>
                <BreadcrumbLink {...link.up(destinationOf(properties.list))}>
                    <ObjectLayoutTitle query={query} />
                </BreadcrumbLink>
            </BreadcrumbItem>
            <BreadcrumbSeparator />
        </>
    );
}

/** Render the first step of a trail, then the steps that do not fit. */
function ObjectTrailStart(properties: {
    /** The first step. */
    readonly children: JSX.Element;
}): JSX.Element {
    return (
        <>
            {properties.children}
            <BreadcrumbItem>
                <BreadcrumbEllipsis />
            </BreadcrumbItem>
            <BreadcrumbSeparator />
        </>
    );
}

/** Render a link to the installation's start, as the person sees it, nothing while unknown. */
function ObjectTrailInstallation<State extends schema.Object>(properties: {
    /** The view whose start the step links to. */
    readonly view: View<State>;
}): JSX.Element {
    const installation = useInstallation();
    const link = useLink(properties.view);

    return (
        <Show when={installation()}>
            {(shown) => {
                // show the app's icon and title, linked to its start where it has one
                const label = (
                    <>
                        <Glyph glyph={shown().icon} xstyle={styles.glyph} />
                        {shown().title}
                    </>
                );

                return (
                    <>
                        <BreadcrumbItem>
                            <Show when={properties.view.start()} fallback={<span>{label}</span>}>
                                {(start) => (
                                    <BreadcrumbLink
                                        {...link.up({ route: start(), parameters: {} })}
                                    >
                                        {label}
                                    </BreadcrumbLink>
                                )}
                            </Show>
                        </BreadcrumbItem>
                        <BreadcrumbSeparator />
                    </>
                );
            }}
        </Show>
    );
}

/** Render a link to the listing of a type's objects, unless the installation's step links there. */
function ObjectTrailListing<State extends schema.Object>(properties: {
    /** The view whose routes the trail links to. */
    readonly view: View<State>;
    /** The type. */
    readonly type: ObjectType;
    /** The name of the layout, the first by default. */
    readonly layout: string | undefined;
}): JSX.Element {
    // link the listing, leaving out the view's start where the app's step links there already
    const locale = useLocale();
    const link = useLink(properties.view);
    const installation = useInstallation();
    const listing = () => {
        const route = properties.view.listing(properties.type);

        return installation() !== null && route === properties.view.start() ? undefined : route;
    };

    // read the title of the layout
    const title = () =>
        properties.type.presentation.layouts?.find(({ name }) => name === properties.layout)?.title;

    return (
        <Show when={listing()}>
            {(route) => (
                <>
                    <BreadcrumbItem>
                        <BreadcrumbLink
                            {...link.up({
                                route: route(),
                                parameters: {},
                                query: { layout: properties.layout ?? undefined },
                            })}
                        >
                            {route().title(locale(), {}, title())}
                        </BreadcrumbLink>
                    </BreadcrumbItem>
                    <BreadcrumbSeparator />
                </>
            )}
        </Show>
    );
}

/** Render an object as a step: a link to its route or its app, with its preview and actions. */
function ObjectTrailLink<State extends schema.Object>(
    properties: ObjectTrailProperties<State>,
): JSX.Element {
    // find the object's route in this view
    const link = useLink(properties.view);
    const to = useTrailDestination(properties.view, () => properties.reference);
    const above = () => {
        const destination = to();

        return destination === undefined ? {} : link.up(destination);
    };

    return (
        <>
            <BreadcrumbItem>
                <ObjectChip reference={properties.reference}>
                    <BreadcrumbLink
                        {...above()}
                        ref={placeAt(() => Place.selected([properties.reference]))}
                        render={(attributes) => (
                            <ObjectChipTrigger
                                variant="plain"
                                {...attributes}
                                xstyle={styles.step}
                            />
                        )}
                    >
                        <ObjectChipIcon />
                        <ObjectChipTitle />
                    </BreadcrumbLink>
                    <ObjectChipPreview />
                </ObjectChip>
            </BreadcrumbItem>
            <BreadcrumbSeparator />
        </>
    );
}

/** Render an arrow back to the parent or the list. */
function ObjectTrailBack<State extends schema.Object>(
    properties: ObjectTrailProperties<State>,
): JSX.Element {
    // find the list the person comes from, then the parent's route, then the list's
    const locale = useLocale();
    const link = useLink(properties.view);
    const { found, parent } = useTrailParent(() => properties.reference);
    const to = useTrailDestination(properties.view, () => parent() ?? undefined);
    const list = useTrailList(properties.view, () => found()?.type);
    const listing = () => {
        const object = found();

        return object === undefined
            ? undefined
            : (properties.view.listing(object.type) ?? properties.view.start());
    };
    const back = () => {
        // return to the nearest one
        const opened = list();
        const above = to();
        const route = listing();

        return opened !== undefined
            ? link.up(destinationOf(opened))
            : above !== undefined
              ? link.up(above)
              : route !== undefined
                ? link.up({ route, parameters: {} })
                : undefined;
    };

    return (
        <Show when={back()}>
            {(attributes) => (
                <BreadcrumbItem priority={Infinity}>
                    <BreadcrumbBack
                        aria-label={locale().render(t.context("action")`Back`)}
                        render={(rendered) => <a {...mergeProperties(rendered, attributes())} />}
                    />
                </BreadcrumbItem>
            )}
        </Show>
    );
}

/** Follow the list of a type that the person opened the page from, absent for another way. */
function useTrailList<State extends schema.Object>(
    view: View<State>,
    type: Accessor<ObjectType | undefined>,
): Accessor<TrailList<State> | undefined> {
    const [, navigate] = useLocation(view);

    return createMemo(() => {
        const shown = type();
        const location = navigate.behind();

        return shown === undefined ||
            location === undefined ||
            location.route !== view.listing(shown)
            ? undefined
            : { type: shown, location };
    });
}

/** Read where a list shows, with the layout and the filter the person left. */
function destinationOf<State extends schema.Object>({ location }: TrailList<State>) {
    const { peek: _, ...query } = location.query;

    return { route: location.route, parameters: {}, query };
}

/** Follow an object and its readable parent. */
function useTrailParent(reference: Accessor<ObjectReference>) {
    // read the object's parent
    const found = useObject(reference);
    const given = createMemo(
        () => {
            const object = found();
            const value = object?.type.parent === undefined ? null : object.row["parent"];

            return value === null || value === undefined ? null : ObjectReference.parse(value);
        },
        { equals: (one, other) => ObjectReference.isSame(one ?? undefined, other ?? undefined) },
    );

    // hide a parent the person cannot read
    const above = useObject(() => given() ?? undefined);
    const parent = () => (above() === undefined ? undefined : given());

    return { found, parent };
}

/** Follow the route of an object in a view. */
function useTrailDestination<State extends schema.Object>(
    view: View<State>,
    reference: Accessor<ObjectReference | undefined>,
) {
    const found = useObject(reference);

    return () => {
        // fill the route's parameter
        const object = found();
        const shown = reference();
        const route = object === undefined ? undefined : view.showing(object.type);
        const name = object === undefined ? undefined : route?.parameter(object.type);

        return shown === undefined || route === undefined || name === undefined
            ? undefined
            : { route, parameters: { [name]: shown } };
    };
}
