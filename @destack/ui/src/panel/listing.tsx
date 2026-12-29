import { ObjectRow, type ObjectType, Place } from "@destack/object";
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
    LOADING_DELAY,
    place,
    Show,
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
    PanelMenuAction,
    PanelMenuButton,
    PanelMenuFold,
    PanelMenuHeading,
    PanelMenuSkeleton,
    PanelMenuSub,
    PanelMenuSubButton,
    PanelMenuSubItem,
} from "./panel.tsx";
import { PanelMenuEnd } from "./end.tsx";
import { contentOr } from "../render/index.ts";
import { LineText } from "../line-text/index.ts";

/** The styles of a listing. */
const styles = style.create({
    // read as the headings of the inspector
    heading: {
        color: color.foreground,
        fontWeight: weight.semibold,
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
    /** What stands below the heading, such as its objects, by default its layouts. */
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
                        />
                    </PanelMenuSortableHeader>
                    <Show when={isOpen()}>
                        <AsyncBoundary delay={LOADING_DELAY} fallback={<PanelMenuSkeleton />}>
                            {contentOr(properties, () => (
                                <PanelMenuLayouts />
                            ))}
                        </AsyncBoundary>
                    </Show>
                </PanelMenuSortableItem>
            </Boundary>
        </PanelMenuListingContext>
    );
}

/** Render the listing's heading: the link to it, its caret, and the button creating an object. */
function PanelMenuListingHeading(properties: {
    /** The title. */
    readonly title: string;
    /** Whether what stands below is open. */
    readonly isOpen: boolean;
    /** Fold what stands below, or open it. */
    readonly onOpenChange: (isOpen: boolean) => void;
}): JSX.Element {
    // read the listing's route
    const { type, badge } = usePanelMenuListing();
    const view = useFrame();
    const route = present(view.listing(type), `the listing of '${type.name}'`);
    const creation = type.creation();
    const link = useLink(view);
    const [location] = useLocation(view);

    // mark it on its live route, unless a row below shows the layout there
    const declared = new Set(type.layouts.map((each) => each.name));
    const isActive = () => {
        const { layout, phase } = location().query;
        const isBelow = route.layouts === "sidebar" && properties.isOpen;

        return (
            location().route === route &&
            phase === undefined &&
            !isBelow &&
            (layout === undefined || declared.has(layout))
        );
    };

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
                <Loading delay={LOADING_DELAY} fallback={null}>
                    <PanelMenuEnd presences={[]} badge={badge()} isBesideAction />
                </Loading>
            </PanelMenuButton>
            <PanelMenuFold
                label={properties.title}
                isOpen={properties.isOpen}
                onOpenChange={properties.onOpenChange}
            />
            <Show when={creation}>
                {(action) => <PanelMenuAction action={action()} icon="plus" />}
            </Show>
        </PanelMenuHeading>
    );
}

/** Read the listing's objects: in their places, else as the type's first layout orders them. */
export function usePanelMenuObjects(): Accessor<readonly ObjectRow[]> {
    // read them in the listing's order
    const { type, own } = usePanelMenuListing();
    const client = useClient({ objects: type });
    const { ordering, order = {} } = type;
    const orderBy = ordering === undefined ? (type.layouts[0]?.orderBy ?? order) : order;
    const found = useQuery(() => client.objects.findMany({ orderBy }));
    const rows = createMemo(() => found().map((row) => ObjectRow.of(row)));

    // leave their badges to their own rows
    own(() => rows().map(({ id }) => id));

    return rows;
}

/** Render the objects of the listing's type below its row, each linked to its own route. */
export function PanelMenuObjects(properties: {
    /** Render the checkbox in place of an object's icon, its icon by default. */
    readonly check?: (row: Accessor<ObjectRow>) => JSX.Element;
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

/** Render the layouts of the listing's type, without those its page shows. */
export function PanelMenuLayouts(): JSX.Element {
    // read the listing's route and the layout it shows
    const { type } = usePanelMenuListing();
    const view = useFrame();
    const route = present(view.listing(type), `the listing of '${type.name}'`);
    const catalog = new LayoutCatalog(type);
    const locale = useLocale();
    const link = useLink(view);
    const [location] = useLocation(view);

    // leave out the declared ones where the page shows them
    const isAll = route.layouts === "sidebar";
    const declared = new Set(type.layouts.map((each) => each.name));
    const layouts = () => catalog.layouts().filter((each) => isAll || !declared.has(each.name));

    // mark the layout the address shows, the first without one
    const isFirst = (name: string) => catalog.shown(undefined).name === name;
    const isActive = (name: string) => {
        const { layout, phase } = location().query;
        const shown = isAll ? catalog.shown(layout).name : layout;

        return location().route === route && phase === undefined && shown === name;
    };

    return (
        <PanelMenuSub>
            <For each={layouts()} keyed={(each) => each.name}>
                {(each) => (
                    <PanelMenuSubItem>
                        <PanelMenuSubButton
                            active={isActive(each().name)}
                            {...link({
                                route,
                                parameters: {},
                                query: {
                                    layout: isFirst(each().name) ? undefined : each().name,
                                    phase: undefined,
                                },
                            })}
                        >
                            <Icon icon={each().icon ?? "layers"} />
                            {locale().render(each().title)}
                        </PanelMenuSubButton>
                    </PanelMenuSubItem>
                )}
            </For>
        </PanelMenuSub>
    );
}
