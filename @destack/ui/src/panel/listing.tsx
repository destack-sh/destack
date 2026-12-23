import { ObjectRow, type ObjectType, Place, type QueryPhase } from "@destack/object";
import { present } from "@destack/schema";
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
import { ChoiceIcon } from "../choice-icon/index.ts";
import { PanelMenuSortableHeader, PanelMenuSortableItem } from "./sortable.tsx";
import { useFrame } from "../frame/context.ts";
import { Icon } from "../icon/index.ts";
import { LAYOUT_PHASES } from "../object-layout/phase.tsx";
import {
    PanelMenuAction,
    PanelMenuButton,
    PanelMenuItem,
    PanelMenuNest,
    PanelMenuSkeleton,
    PanelMenuSub,
    PanelMenuSubButton,
    PanelMenuSubItem,
} from "./panel.tsx";
import { PanelMenuEnd } from "./end.tsx";
import { LineText } from "../line-text/index.ts";

/** The type of a listing's row. */
export interface PanelMenuListingState {
    /** The type the row lists. */
    readonly type: ObjectType;
    /** Take the objects listed below the row, which show their own badge. */
    readonly own: (ids: Accessor<readonly string[]>) => void;
}

/** The type of the nearest listing's row, null outside one. */
const PanelMenuListingContext = createContext<PanelMenuListingState | null>(null);

/** Read the nearest listing's type, refusing a caller outside one. */
export function usePanelMenuListing(): PanelMenuListingState {
    return present(useContext(PanelMenuListingContext), "the listing around");
}

/** Render a type's row, linked to its listing, with a button creating one and what nests below. */
export function PanelMenuListing(properties: {
    /** The type the row lists. */
    readonly type: ObjectType;
    /** What nests below the row, such as its objects. */
    readonly children?: JSX.Element;
}): JSX.Element {
    // read the listing, active on every route listing the type
    const { type } = properties;
    const view = useFrame();
    const route = present(view.listing(type), `the listing of '${type.name}'`);
    const glyph = present(type.declared.icon, `the icon of '${type.name}'`);
    const creation = type.creation();
    const locale = useLocale();
    const link = useLink(view);
    const [location] = useLocation(view);

    // mark the row on its live route, unless a layout the space saved shows there
    const declared = new Set(type.layouts.map((each) => each.name));
    const isActive = () => {
        const { layout, phase } = location().query;

        return (
            location().route === route &&
            phase === undefined &&
            (layout === undefined || declared.has(layout))
        );
    };
    const title = () => locale().capitalize(locale().render(type.declared.title, { count: 2 }));

    // read the badges of its objects without a row below
    const shell = useShell();
    const [owned, setOwned] = createSignal<{ readonly ids: Accessor<readonly string[]> }>(
        { ids: () => [] },
        { ownedWrite: true },
    );
    const rest = () => {
        // take the type's objects by their identifiers
        const badges = shell?.badges() ?? {};
        const below = new Set(owned().ids());
        const ids = Object.keys(badges).filter((id) => type.identifies(id) && !below.has(id));

        return FrameBadge.join(ids.map((id) => badges[id]));
    };

    return (
        <PanelMenuListingContext value={{ type, own: (ids) => void setOwned({ ids }) }}>
            {/* Fail and load apart from the other listings, the row before what nests below */}
            <Boundary ungranted="ask" fallback={BoundaryFailure}>
                <PanelMenuSortableItem name={type.name} title={title()}>
                    <PanelMenuSortableHeader>
                        <PanelMenuButton
                            active={isActive()}
                            data-drag-face
                            {...link({
                                route,
                                parameters: {},
                                query: { layout: undefined, phase: undefined },
                            })}
                        >
                            <Icon icon={glyph} />
                            {title()}
                            {/* Badge of the objects without a row, once those with one load */}
                            <Loading fallback={null}>
                                <PanelMenuEnd
                                    presences={[]}
                                    badge={rest()}
                                    isBesideAction={creation !== undefined}
                                />
                            </Loading>
                        </PanelMenuButton>
                        <Show when={creation}>
                            {(action) => <PanelMenuAction action={action()} icon="plus" />}
                        </Show>
                    </PanelMenuSortableHeader>
                    <Show when={properties.children}>
                        {(children) => (
                            <PanelMenuNest>
                                <AsyncBoundary fallback={<PanelMenuSkeleton />}>
                                    {children()}
                                </AsyncBoundary>
                            </PanelMenuNest>
                        )}
                    </Show>
                </PanelMenuSortableItem>
            </Boundary>
        </PanelMenuListingContext>
    );
}

/** Render a row linking to the view's objects in a lifecycle phase, such as its trash. */
export function PanelMenuPhase(properties: {
    /** The phase the row lists. */
    readonly phase: QueryPhase;
}): JSX.Element {
    // read the view's phase route, active while it shows the phase
    const { phase } = properties;
    const view = useFrame();
    const route = present(view.phases(), `the phase route of view '${view.name}'`);
    const { title, icon } = LAYOUT_PHASES[phase];
    const locale = useLocale();
    const link = useLink(view);
    const [location] = useLocation(view);
    const isActive = () => location().route === route && location().query.phase === phase;

    return (
        <PanelMenuItem>
            <PanelMenuButton
                active={isActive()}
                {...link({ route, parameters: {}, query: { layout: undefined, phase } })}
            >
                <Icon icon={icon} />
                {locale().render(title)}
            </PanelMenuButton>
        </PanelMenuItem>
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
                        <PanelMenuSubButton
                            active={isActive(row())}
                            {...link({
                                route,
                                parameters: { [name]: type.reference(row().scope, row().id) },
                            })}
                        >
                            <ChoiceIcon choice={{ value: row().id, ...appearance(row()) }} />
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

/** Render the layouts the space saved of the listing's type below its row. */
export function PanelMenuLayouts(): JSX.Element {
    // read the listing's route and the layout it shows
    const { type } = usePanelMenuListing();
    const view = useFrame();
    const route = present(view.listing(type), `the listing of '${type.name}'`);
    const catalog = new LayoutCatalog(type);
    const locale = useLocale();
    const link = useLink(view);
    const [location] = useLocation(view);

    // list the saved layouts, leaving out those replacing a declared one
    const declared = new Set(type.layouts.map((each) => each.name));
    const saved = () => catalog.layouts().filter((each) => !declared.has(each.name));
    const isActive = (name: string) =>
        location().route === route && location().query.layout === name;

    return (
        <PanelMenuSub>
            <For each={saved()} keyed={(each) => each.name}>
                {(each) => (
                    <PanelMenuSubItem>
                        <PanelMenuSubButton
                            active={isActive(each().name)}
                            {...link({ route, parameters: {}, query: { layout: each().name } })}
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
