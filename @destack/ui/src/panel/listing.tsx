import { type Action, type Layout, ObjectRow, type ObjectType, Place } from "@destack/object";
import { present } from "@destack/schema";
import * as style from "@destack/style";
import { color, weight } from "@destack/theme/tokens.stylex";
import {
    type Accessor,
    Boundary,
    createContext,
    createMemo,
    createSignal,
    For,
    type JSX,
    LayoutCatalog,
    Loading,
    place,
    type QueryAccessor,
    Show,
    untrack,
    useAppearance,
    useClient,
    useContext,
    useLink,
    useLocale,
    useLocation,
    usePresencesOf,
    useQuery,
} from "@destack/view";
import { FrameBadge, useShell } from "@destack/view/frame";
import { AsyncBoundary, BoundaryFailure } from "../boundary/index.ts";
import { ObjectRowIcon } from "../avatar/index.ts";
import { PanelMenuSortableHeader, PanelMenuSortableItem } from "./sortable.tsx";
import { useFrame } from "../frame/context.ts";
import { Icon } from "../icon/index.ts";
import { useFold } from "./group.tsx";
import {
    menuActionStyle,
    PanelMenuButton,
    PanelMenuFold,
    PanelMenuHeading,
    PanelMenuSkeleton,
    PanelMenuSub,
    PanelMenuSubButton,
    PanelMenuSubItem,
} from "./panel.tsx";
import { PanelMenuEnd } from "./end.tsx";
import { PanelAddButton } from "./section.tsx";
import { LineText } from "../line-text/index.ts";

/** The styles of a listing. */
const styles = style.create({
    // read as the headings of the inspector
    heading: {
        color: color.foreground,
        fontWeight: weight.regular,
    },
});

/** The type of a listing's row. */
export interface PanelMenuListingState {
    /** The type the row lists. */
    readonly type: ObjectType;
    /** The badges of its objects without a row below. */
    readonly badge: Accessor<FrameBadge | undefined>;
    /** Take the objects listed below the row, which show their own badge. */
    readonly own: (ids: Accessor<readonly string[]>) => void;
}

/** The type of the nearest listing's row, null outside one. */
const PanelMenuListingContext = createContext<PanelMenuListingState | null>(null);

/** Read the nearest listing's type, refusing a caller outside one. */
export function usePanelMenuListing(): PanelMenuListingState {
    return present(useContext(PanelMenuListingContext), "the listing around");
}

/** Render a type's listing: its heading, then what stands below. */
export function PanelMenuListing(properties: {
    /** The type the row lists. */
    readonly type: ObjectType;
    /** The ways to add an object, the type's creation by default. */
    readonly add?: readonly Action[];
    /** What stands below the type's layouts, such as its objects. */
    readonly children?: JSX.Element;
}): JSX.Element {
    // title the heading, and follow whether the person folds the listing
    const { type } = properties;
    const [isOpen, open] = useFold(() => type.name);
    const locale = useLocale();
    const title = () => locale().capitalize(locale().render(type.declared.title, { count: 2 }));

    // read the badges of its objects without a row below
    const shell = useShell();
    const [owned, setOwned] = createSignal<{ readonly ids: Accessor<readonly string[]> }>(
        { ids: () => [] },
        { ownedWrite: true },
    );
    const badge = () => {
        // take the type's objects by their identifiers
        const badges = shell?.badges() ?? {};
        const below = new Set(isOpen() ? owned().ids() : []);
        const ids = Object.keys(badges).filter((id) => type.identifies(id) && !below.has(id));

        return FrameBadge.join(ids.map((id) => badges[id]));
    };

    return (
        <PanelMenuListingContext value={{ type, badge, own: (ids) => void setOwned({ ids }) }}>
            {/* Fail and load apart from the other listings */}
            <Boundary ungranted="ask" fallback={BoundaryFailure}>
                <PanelMenuSortableItem name={type.name} title={title()}>
                    <PanelMenuSortableHeader>
                        <PanelMenuListingHeading
                            title={title()}
                            isOpen={isOpen()}
                            onOpenChange={open}
                            add={properties.add}
                        />
                    </PanelMenuSortableHeader>
                    <Show when={isOpen()}>
                        <AsyncBoundary fallback={<PanelMenuSkeleton />}>
                            <PanelMenuLayouts types={[type]} />
                            {properties.children}
                        </AsyncBoundary>
                    </Show>
                </PanelMenuSortableItem>
            </Boundary>
        </PanelMenuListingContext>
    );
}

/** Render the layouts of some types as rows, such as the folders of a mailbox. */
export function PanelMenuLayouts(properties: {
    /** The types. */
    readonly types: readonly ObjectType[];
    /** The names of the first layouts, those of one name in the order of the types. */
    readonly order?: readonly string[];
}): JSX.Element {
    // sort the layouts of every type together
    const catalogs = untrack(() => properties.types).map((type) => ({
        type,
        catalog: new LayoutCatalog(type),
    }));
    const placeOf = (name: string) => {
        const { order = [] } = properties;
        const index = order.indexOf(name);

        return index === -1 ? order.length : index;
    };
    const rows = () =>
        catalogs
            .flatMap(({ type, catalog }) =>
                catalog.layouts().map((layout) => ({ type, catalog, layout })),
            )
            .toSorted((one, other) => placeOf(one.layout.name) - placeOf(other.layout.name));

    return (
        <PanelMenuSub>
            <For each={rows()} keyed={({ type, layout }) => `${type.name} ${layout.name}`}>
                {(each) => (
                    <PanelMenuSubItem>
                        <PanelMenuLayoutButton {...each()} />
                    </PanelMenuSubItem>
                )}
            </For>
        </PanelMenuSub>
    );
}

/** A layout of a type. */
interface PanelMenuLayout {
    /** The type. */
    readonly type: ObjectType;
    /** The type's layouts. */
    readonly catalog: LayoutCatalog;
    /** The layout. */
    readonly layout: Layout;
}

/** Render the link to a listing in one layout, with its badge. */
function PanelMenuLayoutButton(properties: PanelMenuLayout): JSX.Element {
    // read the listing's route
    const locale = useLocale();
    const view = useFrame();
    const link = useLink(view);
    const [location] = useLocation(view);
    const route = () =>
        present(view.listing(properties.type), `the listing of '${properties.type.name}'`);

    // mark the layout the address shows, the first without one
    const isFirst = () => properties.catalog.shown(undefined).name === properties.layout.name;
    const isActive = () => {
        const { layout, phase } = location().query;
        const isListed = location().route === route() && phase === undefined;

        return isListed && properties.catalog.shown(layout).name === properties.layout.name;
    };

    return (
        <PanelMenuSubButton
            active={isActive()}
            {...link({
                route: route(),
                parameters: {},
                query: {
                    layout: isFirst() ? undefined : properties.layout.name,
                    phase: undefined,
                },
            })}
        >
            <Icon icon={properties.layout.icon ?? "layers"} />
            <span>{locale().render(properties.layout.title)}</span>
            <Show when={properties.layout.badge}>
                {(badge) => (
                    <Loading fallback={null}>
                        <PanelMenuLayoutBadge
                            type={properties.type}
                            layout={properties.layout}
                            badge={badge()}
                        />
                    </Loading>
                )}
            </Show>
        </PanelMenuSubButton>
    );
}

/** Render how many objects the badge of a layout counts. */
function PanelMenuLayoutBadge(properties: {
    /** The type. */
    readonly type: ObjectType;
    /** The layout. */
    readonly layout: Layout;
    /** What the badge counts. */
    readonly badge: NonNullable<Layout["badge"]>;
}): JSX.Element {
    // count the objects of the whole layout
    const type = untrack(() => properties.type);
    const client = useClient({ object: type });
    const totals = useQuery(() => {
        const { where } = properties.badge;

        return client.object.totals({
            layout: { ...properties.layout, groupBy: [], totals: {} },
            ...(where === undefined ? {} : { where }),
        });
    });

    // show a badge or a plain count
    const count = () => totals().count();
    const isUrgent = () => properties.badge.isUrgent === true;
    const badge = () =>
        isUrgent() && count() > 0 ? { count: count(), isUrgent: true } : undefined;

    return <PanelMenuEnd presences={[]} badge={badge()} count={isUrgent() ? undefined : count()} />;
}

/** Render the listing's heading: the link to it, its caret, and the button creating an object. */
function PanelMenuListingHeading(properties: {
    /** The title. */
    readonly title: string;
    /** Whether what stands below is open. */
    readonly isOpen: boolean;
    /** Fold what stands below, or open it. */
    readonly onOpenChange: (isOpen: boolean) => void;
    /** The ways to add an object, the type's creation by default. */
    readonly add: readonly Action[] | undefined;
}): JSX.Element {
    // read the listing's route
    const { type, badge } = usePanelMenuListing();
    const view = useFrame();
    const route = present(view.listing(type), `the listing of '${type.name}'`);
    const add = () => properties.add ?? type.creation();
    const link = useLink(view);
    const [location] = useLocation(view);

    // mark it on its live route while the row below is folded away
    const isActive = () =>
        location().route === route && location().query.phase === undefined && !properties.isOpen;

    return (
        <PanelMenuHeading>
            <PanelMenuButton
                active={isActive()}
                data-drag-face
                xstyle={styles.heading}
                {...link({
                    route,
                    parameters: {},
                    query: { layout: undefined, phase: undefined },
                })}
            >
                {properties.title}
                {/* Badge of the objects without a row, once those with one load */}
                <Loading fallback={null}>
                    <PanelMenuEnd presences={[]} badge={badge()} isBesideAction />
                </Loading>
            </PanelMenuButton>
            <PanelMenuFold
                label={properties.title}
                isOpen={properties.isOpen}
                onOpenChange={properties.onOpenChange}
            />
            <Show when={add()}>
                {(ways) => <PanelAddButton add={ways()} icon="plus" xstyle={menuActionStyle} />}
            </Show>
        </PanelMenuHeading>
    );
}

/** Read the listing's objects: in their places, else as the type's first layout orders them. */
export function usePanelMenuObjects(): Accessor<readonly ObjectRow[]> &
    Pick<QueryAccessor<unknown>, "status"> {
    // read them in the listing's order
    const { type, own } = usePanelMenuListing();
    const client = useClient({ objects: type });
    const { ordering, order = {} } = type;
    const orderBy = ordering === undefined ? (type.layouts[0]?.orderBy ?? order) : order;
    const found = useQuery(() => client.objects.findMany({ orderBy }));
    const rows = createMemo(() => found().map((row) => ObjectRow.of(row)));

    // leave their badges to their own rows
    own(() => rows().map(({ id }) => id));

    return Object.assign(rows, { status: found.status });
}

/** Render the objects of the listing's type below its row, each linked to its own route. */
export function PanelMenuObjects(properties: {
    /** Render the checkbox in place of an object's icon, its icon by default. */
    readonly check?: (row: Accessor<ObjectRow>) => JSX.Element;
    /** Render the mark after an object's title, such as of a running import, none by default. */
    readonly mark?: (row: Accessor<ObjectRow>) => JSX.Element;
    /** Render the action at the end of an object's row, none by default. */
    readonly children?: (row: Accessor<ObjectRow>) => JSX.Element;
}): JSX.Element {
    // read the objects, the route showing one, and the parameter taking it
    const { type } = usePanelMenuListing();
    const view = useFrame();
    const rows = usePanelMenuObjects();
    const route = present(view.showing(type), `the route showing a '${type.name}'`);
    const name = present(route.parameter(type), `the parameter taking a '${type.name}'`);
    const appearance = useAppearance(type);
    const presences = usePresencesOf(type);
    const shell = useShell();
    const link = useLink(view);
    const [location] = useLocation(view);
    const isActive = (row: ObjectRow) =>
        location().route === route && location().objects[name]?.id === row.id;

    return (
        <PanelMenuSub>
            <For each={rows()} keyed={(row) => row.id}>
                {(row) => (
                    <PanelMenuSubItem
                        ref={place(() => Place.current(type.reference(row().scope, row().id)))}
                    >
                        {properties.check?.(row)}
                        <PanelMenuSubButton
                            active={isActive(row())}
                            {...link({
                                route,
                                parameters: { [name]: type.reference(row().scope, row().id) },
                            })}
                        >
                            <Show when={properties.check === undefined}>
                                <ObjectRowIcon object={type} row={row()} />
                            </Show>
                            <LineText text={appearance(row()).title} />
                            {properties.mark?.(row)}
                            <PanelMenuEnd
                                presences={presences().get(row().id) ?? []}
                                badge={shell?.badges()[row().id]}
                                isBesideAction={properties.children !== undefined}
                            />
                        </PanelMenuSubButton>
                        {properties.children?.(row)}
                    </PanelMenuSubItem>
                )}
            </For>
        </PanelMenuSub>
    );
}
