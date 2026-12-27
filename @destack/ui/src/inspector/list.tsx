import type { JsonCondition } from "@destack/db";
import { AsyncBoundary } from "../boundary/index.ts";
import { t } from "@destack/locale";
import type { Layout, ObjectType, QueryPhase, QuickFilter } from "@destack/object";
import { isSameList, present } from "@destack/schema";
import * as style from "@destack/style";
import { ObjectTypeReference } from "@destack/sync";
import { space, stroke } from "@destack/theme/tokens.stylex";
import {
    type Accessor,
    createContext,
    createDeferred,
    createMemo,
    For,
    type JSX,
    LayoutCatalog,
    Loading,
    type LocationList,
    Show,
    useClient,
    useContext,
    useLocationState,
    useLocale,
    useLocation,
    useObjectType,
    useQuery,
    useRelations,
    useView,
} from "@destack/view";
import { Facet, FacetQuickFilter } from "../facet/index.ts";
import { useFrame } from "../frame/context.ts";
import { contentOr } from "../render/index.ts";
import { ItemGroup } from "../item/index.ts";
import { ObjectFilter, useObjectFilter } from "../object-filter/index.ts";
import {
    ObjectLayoutOptions,
    ObjectLayoutOptionsChanges,
    ObjectLayoutOptionsDisplay,
    ObjectLayoutOptionsGrouping,
    ObjectLayoutOptionsOrdering,
} from "../object-layout-options/index.ts";
import {
    ObjectProperties,
    ObjectPropertiesHeader,
    ObjectPropertiesTitle,
} from "../object-properties/index.ts";
import { SkeletonText } from "../skeleton/index.ts";
import { Inspector } from "./inspector.tsx";

/** The styles of a list's inspector. */
const styles = style.create({
    quick: {
        // take no room without a filter
        display: { default: null, ":empty": "none" },
        // line the icons up with the headings, the rows' padding outside it
        marginInline: `calc(-1 * (${space[4]} + ${stroke.border}))`,
    },
    // line the changes up with the rows, their own padding outside it
    changes: {
        display: { default: null, ":empty": "none" },
        marginInline: `calc(-1 * ${space[4]})`,
    },
    options: {
        display: "flex",
        flexDirection: "column",
        gap: space[1],
    },
});

/** The list a page shows, which its inspector's parts share. */
export class InspectorListState {
    /** The type of its objects. */
    readonly object: ObjectType;
    /** The layouts of the type. */
    readonly catalog: LayoutCatalog;
    /** The list, as the page's entry has it. */
    readonly list: Accessor<LocationList>;
    /** The layout the page's address picks, else the first. */
    readonly layout: Accessor<Layout>;
    /** The lifecycle phase the list shows, undefined for the live objects. */
    readonly phase: Accessor<QueryPhase | undefined>;
    /** How many objects the filter leaves. */
    readonly count: Accessor<number>;

    /** Follow the list of a type in the page around. */
    constructor(object: ObjectType, list: Accessor<LocationList>) {
        // take the type and the list
        const [location] = useLocation(useFrame());
        this.object = object;
        this.catalog = new LayoutCatalog(object);
        this.list = list;
        this.phase = () => location().query.phase;
        this.layout = createMemo(() => {
            const [first] = this.catalog.layouts();
            const name = location().query.layout;

            return this.catalog.layout(name ?? present(first, `a layout of '${object.name}'`).name);
        });

        // count the objects the filter leaves, without the layout's groups
        const client = useClient({ object });
        const totals = useQuery(() => {
            const { groupBy: _groupBy, ...ungrouped } = this.layout();

            return client.object.totals({
                layout: { ...ungrouped, totals: {} },
                ...this.where(list().filter),
            });
        });
        this.count = createDeferred(() => totals().count());
    }

    /** Read the part of a query that finds the list's objects under some conditions. */
    where(...conditions: readonly JsonCondition[]) {
        const phase = this.phase();

        return {
            where: { AND: [...conditions, this.list().within] },
            ...(phase === undefined ? {} : { phase }),
        };
    }
}

/** The list of the nearest inspector, null outside one. */
const InspectorListContext = createContext<InspectorListState | null>(null);

/** Read the list of the nearest inspector, refusing a caller outside one. */
export function useInspectorList(): InspectorListState {
    return present(useContext(InspectorListContext), "an inspector's list around");
}

/** Render the list the page around shows, by default its counts and options. */
export function InspectorList(properties: {
    /** The parts. */
    readonly children?: JSX.Element;
}): JSX.Element {
    // read the list, and its type anew for another type alone
    const view = useView();
    const { state } = useLocationState();
    const list = createMemo((shown: LocationList | undefined) => state().list ?? shown);
    const reference = createMemo(() => list()?.object, {
        equals: (one, other) =>
            one === other ||
            (one !== undefined &&
                other !== undefined &&
                ObjectTypeReference.key(one) === ObjectTypeReference.key(other)),
    });

    return (
        <Show when={reference()} keyed>
            {(shown) => {
                const type = useObjectType(
                    () => shown,
                    () => view().space,
                );

                return (
                    <Loading fallback={<SkeletonText lines={3} />}>
                        <Show when={type()} keyed>
                            {(object) => (
                                <InspectorListRoot
                                    state={
                                        new InspectorListState(object, () =>
                                            present(list(), "the page's list"),
                                        )
                                    }
                                >
                                    {contentOr(properties, () => (
                                        <Inspector>
                                            <InspectorListQuickFilters />
                                            <InspectorListFacets />
                                            <InspectorListOptions />
                                        </Inspector>
                                    ))}
                                </InspectorListRoot>
                            )}
                        </Show>
                    </Loading>
                );
            }}
        </Show>
    );
}

/** Share a list with the parts inside, each change of its filter made in the page's entry. */
function InspectorListRoot(properties: {
    /** The list. */
    readonly state: InspectorListState;
    /** The parts. */
    readonly children: JSX.Element;
}): JSX.Element {
    // filter the list in the page's entry
    const { state } = properties;
    const relations = useRelations();
    const { change } = useLocationState();
    const filter = (condition: JsonCondition) =>
        change({ list: { ...state.list(), filter: condition } });

    return (
        <InspectorListContext value={state}>
            <ObjectFilter
                filters={state.object.filters(state.catalog.active(), relations())}
                value={state.list().filter}
                onValueChange={filter}
            >
                {properties.children}
            </ObjectFilter>
        </InspectorListContext>
    );
}

/** Render the type's quick filters that find some of the list's objects. */
export function InspectorListQuickFilters(): JSX.Element {
    const { object } = useInspectorList();

    return (
        <ItemGroup xstyle={styles.quick}>
            <For each={object.quickFilters()}>
                {(quick) => (
                    <AsyncBoundary fallback={null}>
                        <InspectorListQuickFilter filter={quick} />
                    </AsyncBoundary>
                )}
            </For>
        </ItemGroup>
    );
}

/** Render a quick filter that finds some of the list's objects, or that the filter has. */
function InspectorListQuickFilter(properties: {
    /** The quick filter. */
    readonly filter: QuickFilter;
}): JSX.Element {
    // count the objects with it where the list's filter lacks it, else without it
    const state = useInspectorList();
    const client = useClient({ object: state.object });
    const filter = useObjectFilter();
    const isPicked = () => filter.has(properties.filter.where);
    const other = useQuery(() =>
        client.object.aggregate({
            layout: state.layout(),
            ...state.where(
                filter.beside(properties.filter.where),
                ...(isPicked() ? [] : [properties.filter.where]),
            ),
            values: { count: { function: "count" } },
        }),
    );
    const beside = () => other()[0]?.values["count"] ?? 0;
    const found = () => (isPicked() ? state.count() : beside());
    const all = () => (isPicked() ? beside() : state.count());

    // leave out one that finds nothing or everything, unless the filter has it
    const isTelling = () => isPicked() || (found() > 0 && found() < all());

    return (
        <Show when={isTelling()}>
            <FacetQuickFilter filter={properties.filter} count={found()} total={all()} />
        </Show>
    );
}

/** Render the list's objects counted by each field of its layout, a value filtering by it. */
export function InspectorListFacets(): JSX.Element {
    // list the fields people group the objects by, the type's properties first
    const state = useInspectorList();
    const relations = useRelations();
    const { object } = state;
    const rank = (name: string) => {
        const place = object.properties.indexOf(name);

        return place === -1 ? object.properties.length : place;
    };
    const groupings = () =>
        object
            .groupings({}, relations())
            .map((each) => each.name)
            .toSorted((one, other) => rank(one) - rank(other));

    // count by the layout's facets, else by those fields, without the ones every object shares
    const counted = createMemo(
        () =>
            (state.layout().facets ?? groupings()).filter(
                (name) => !Object.hasOwn(state.list().within, name),
            ),
        { equals: isSameList },
    );

    return (
        <For each={counted()}>
            {(name) => (
                <AsyncBoundary fallback={<SkeletonText lines={3} />}>
                    <InspectorListFacet name={name} />
                </AsyncBoundary>
            )}
        </For>
    );
}

/** Render a field's values with how many of the list's objects have each. */
function InspectorListFacet(properties: {
    /** The field. */
    readonly name: string;
}): JSX.Element {
    // count the objects under the filter's other conditions
    const state = useInspectorList();
    const client = useClient({ object: state.object });
    const filter = useObjectFilter();
    const facet = useQuery(() =>
        client.object.facet({
            name: properties.name,
            layout: state.layout(),
            ...state.where(filter.without(properties.name)),
        }),
    );

    // leave out a field whose value all the objects share
    return (
        <Show when={facet().values.length > 1}>
            <Facet facet={facet()} />
        </Show>
    );
}

/** Render how the list shows, groups and orders its objects, which a phase fixes. */
export function InspectorListOptions(): JSX.Element {
    const state = useInspectorList();
    const locale = useLocale();

    return (
        <Show when={state.phase() === undefined}>
            <ObjectLayoutOptions
                object={state.object}
                layout={state.layout()}
                onLayoutChange={(next) => state.catalog.arrange(next)}
            >
                <ObjectProperties>
                    <ObjectPropertiesHeader>
                        <ObjectPropertiesTitle>
                            {locale().render(t.context("title")`Display`)}
                        </ObjectPropertiesTitle>
                    </ObjectPropertiesHeader>
                    <div {...style.attrs(styles.options)}>
                        <ObjectLayoutOptionsDisplay />
                        <ObjectLayoutOptionsGrouping />
                        <ObjectLayoutOptionsOrdering />
                        <div {...style.attrs(styles.changes)}>
                            <ObjectLayoutOptionsChanges catalog={state.catalog} />
                        </div>
                    </div>
                </ObjectProperties>
            </ObjectLayoutOptions>
        </Show>
    );
}
