import type { JsonCondition } from "@destack/db";
import { t } from "@destack/locale";
import { type Layout, type ObjectType, QuickFilter, type QueryPhase } from "@destack/object";
import { canonicalize, present } from "@destack/schema";
import * as style from "@destack/style";
import { ObjectTypeReference } from "@destack/sync";
import { space, weight } from "@destack/theme/tokens.stylex";
import type { View } from "@destack/view/declare";
import {
    Boundary,
    createMemo,
    For,
    type JSX,
    LayoutCatalog,
    Loading,
    type LocationList,
    Show,
    untrack,
    useClient,
    useEntryState,
    useLocale,
    useLocation,
    useObjectType,
    useQuery,
    useRelations,
    useView,
} from "@destack/view";
import { BoundaryFailure } from "../boundary/index.ts";
import {
    Collapsible,
    CollapsibleContent,
    CollapsibleIndicator,
    CollapsibleTrigger,
} from "../collapsible/index.ts";
import { Header, HeaderIcon, HeaderTitle } from "../header/index.ts";
import { Icon } from "../icon/index.ts";
import { ItemGroup } from "../item/index.ts";
import { Loader } from "../loader/index.ts";
import {
    ObjectFilter,
    ObjectFilterFacet,
    ObjectFilterList,
    ObjectQuickFilter,
    useObjectFilter,
} from "../object-filter/index.ts";
import {
    ObjectLayoutOptions,
    ObjectLayoutOptionsChanges,
    ObjectLayoutOptionsDisplay,
    ObjectLayoutOptionsGrouping,
    ObjectLayoutOptionsOrdering,
} from "../object-layout-options/index.ts";
import { ObjectTypeLink } from "../object-type/index.ts";
import { SectionCount } from "../section/index.ts";
import { SkeletonText } from "../skeleton/index.ts";
import { Inspector } from "./inspector.tsx";

/** The styles of an inspected list. */
const styles = style.create({
    // end the header's type at the edge of the rows below
    type: {
        marginInlineEnd: space.rowInset,
    },
    filter: {
        display: "flex",
        flexWrap: "wrap",
        alignItems: "center",
        gap: space[2],
    },
    quick: {
        // line the icons up with the headings, the rows' padding outside it
        marginInline: `calc(-1 * ${space[4]})`,
    },
    trigger: {
        display: "flex",
        alignItems: "center",
        gap: space[1],
        fontWeight: weight.semibold,
    },
    options: {
        display: "flex",
        flexDirection: "column",
        gap: space[1],
    },
});

/** Render the list a page shows: its filter, how it shows, and its objects counted by field. */
export function InspectorList(properties: {
    /** The view whose list it inspects. */
    readonly view: View;
    /** The list. */
    readonly list: LocationList;
}): JSX.Element {
    // read the list's type, anew for another type alone
    const view = useView();
    const reference = createMemo(() => properties.list.object, {
        equals: (one, other) => ObjectTypeReference.key(one) === ObjectTypeReference.key(other),
    });
    const type = useObjectType(reference, () => view().space);

    return (
        <Loading fallback={<Loader />}>
            <Show when={type()} keyed>
                {(object) => (
                    <InspectorListContent
                        view={properties.view}
                        list={properties.list}
                        object={object}
                    />
                )}
            </Show>
        </Loading>
    );
}

/** The properties of a list's content. */
interface InspectorListContentProperties {
    /** The view whose list it inspects. */
    readonly view: View;
    /** The list. */
    readonly list: LocationList;
    /** The type of its objects. */
    readonly object: ObjectType;
}

/** Render what a list of a type shows and how, each change made in the page's entry. */
function InspectorListContent(properties: InspectorListContentProperties): JSX.Element {
    // read the layout the page's address picks, else the first
    const locale = useLocale();
    const object = untrack(() => properties.object);
    const catalog = new LayoutCatalog(object);
    const [location] = useLocation(untrack(() => properties.view));
    const layout = createMemo(() => {
        const [first] = catalog.layouts();
        const name = location().query.layout;

        return catalog.layout(name ?? present(first, `a layout of '${object.name}'`).name);
    });

    // filter the list in the page's entry
    const relations = useRelations();
    const { change } = useEntryState();
    const filter = (condition: JsonCondition) =>
        change({ list: { ...properties.list, filter: condition } });

    // count the objects the filter leaves
    const client = useClient({ object });
    const totals = useQuery(() => {
        const { phase } = location().query;

        return client.object.totals({
            layout: { ...layout(), totals: { count: { function: "count" } } },
            where: { AND: [properties.list.filter, properties.list.within] },
            ...(phase === undefined ? {} : { phase }),
        });
    });
    const total = () => Number(totals().of()?.["count"] ?? 0);

    // list the fields people group the objects by, the type's properties first
    const groupings = () => {
        const rank = (name: string) => {
            const place = object.properties.indexOf(name);

            return place === -1 ? object.properties.length : place;
        };

        return object
            .groupings({}, relations())
            .map((each) => each.name)
            .toSorted((one, other) => rank(one) - rank(other));
    };

    // count by the layout's facets, else by those fields, without the ones every object shares
    const counted = createMemo(
        () =>
            (layout().facets ?? groupings()).filter(
                (name) => !Object.hasOwn(properties.list.within, name),
            ),
        { equals: (one, other) => canonicalize(one) === canonicalize(other) },
    );

    return (
        <ObjectFilter
            filters={object.filters(catalog.active(), relations())}
            value={properties.list.filter}
            onValueChange={filter}
        >
            {/* Layout's title, then the type */}
            <Header>
                <Show when={layout().icon} keyed>
                    {(icon) => (
                        <HeaderIcon>
                            <Icon icon={icon} />
                        </HeaderIcon>
                    )}
                </Show>
                <HeaderTitle>{locale().render(layout().title)}</HeaderTitle>
                <Loading fallback={null}>
                    <SectionCount>{locale().number(total())}</SectionCount>
                </Loading>
                <ObjectTypeLink object={object} xstyle={styles.type} />
            </Header>

            <Inspector>
                {/* Filter, once it has conditions */}
                <Show when={Object.keys(properties.list.filter).length > 0}>
                    <div {...style.attrs(styles.filter)}>
                        <ObjectFilterList />
                    </div>
                </Show>

                {/* Quick filters that find some of the objects */}
                <ItemGroup xstyle={styles.quick}>
                    <For each={QuickFilter.of(object)}>
                        {(quick) => (
                            <Boundary ungranted="ask" fallback={BoundaryFailure}>
                                <Loading fallback={null}>
                                    <InspectorListQuickFilter
                                        {...properties}
                                        filter={quick}
                                        count={total()}
                                        layout={layout()}
                                        phase={location().query.phase}
                                    />
                                </Loading>
                            </Boundary>
                        )}
                    </For>
                </ItemGroup>

                {/* Objects counted by each field, a value filtering by it */}
                <For each={counted()}>
                    {(name) => (
                        <Boundary ungranted="ask" fallback={BoundaryFailure}>
                            <Loading fallback={<SkeletonText lines={3} />}>
                                <InspectorListFacet
                                    {...properties}
                                    name={name}
                                    layout={layout()}
                                    phase={location().query.phase}
                                />
                            </Loading>
                        </Boundary>
                    )}
                </For>

                {/* Display, grouping and order, which a phase fixes */}
                <Show when={location().query.phase === undefined}>
                    <ObjectLayoutOptions
                        object={object}
                        layout={layout()}
                        onLayoutChange={(next) => catalog.arrange(next)}
                    >
                        <Collapsible defaultOpen={false}>
                            <CollapsibleTrigger xstyle={styles.trigger}>
                                {locale().render(t.context("title")`Display`)}
                                <CollapsibleIndicator />
                            </CollapsibleTrigger>
                            <CollapsibleContent>
                                <div {...style.attrs(styles.options)}>
                                    <ObjectLayoutOptionsDisplay />
                                    <ObjectLayoutOptionsGrouping />
                                    <ObjectLayoutOptionsOrdering />
                                    <ObjectLayoutOptionsChanges catalog={catalog} />
                                </div>
                            </CollapsibleContent>
                        </Collapsible>
                    </ObjectLayoutOptions>
                </Show>
            </Inspector>
        </ObjectFilter>
    );
}

/** Render a quick filter that finds some of the list's objects, or that the filter has. */
function InspectorListQuickFilter(
    properties: InspectorListContentProperties & {
        /** The quick filter. */
        readonly filter: QuickFilter;
        /** How many objects the list shows. */
        readonly count: number;
        /** The layout. */
        readonly layout: Layout;
        /** The lifecycle phase the list shows, none for the live objects. */
        readonly phase: QueryPhase | undefined;
    },
): JSX.Element {
    // count the objects with it where the list's filter lacks it, else without it
    const client = useClient({ object: untrack(() => properties.object) });
    const state = useObjectFilter();
    const isPicked = () => state.has(properties.filter.where);
    const others = () => state.beside(properties.filter.where);
    const other = useQuery(() =>
        client.object.aggregate({
            layout: properties.layout,
            where: {
                AND: [
                    others(),
                    ...(isPicked() ? [] : [properties.filter.where]),
                    properties.list.within,
                ],
            },
            values: { count: { function: "count" } },
            ...(properties.phase === undefined ? {} : { phase: properties.phase }),
        }),
    );
    const beside = () => other()[0]?.values["count"] ?? 0;
    const found = () => (isPicked() ? properties.count : beside());
    const all = () => (isPicked() ? beside() : properties.count);

    // leave out one that finds nothing or everything, unless the filter has it
    const isTelling = () => isPicked() || (found() > 0 && found() < all());

    return (
        <Show when={isTelling()}>
            <ObjectQuickFilter filter={properties.filter} count={found()} total={all()} />
        </Show>
    );
}

/** Render a field's values with how many of the list's objects have each. */
function InspectorListFacet(
    properties: InspectorListContentProperties & {
        /** The field. */
        readonly name: string;
        /** The layout. */
        readonly layout: Layout;
        /** The lifecycle phase the list shows, none for the live objects. */
        readonly phase: QueryPhase | undefined;
    },
): JSX.Element {
    // count the objects under the filter's other conditions
    const client = useClient({ object: untrack(() => properties.object) });
    const filter = useObjectFilter();
    const facet = useQuery(() =>
        client.object.facet({
            name: properties.name,
            layout: properties.layout,
            where: { AND: [filter.without(properties.name), properties.list.within] },
            ...(properties.phase === undefined ? {} : { phase: properties.phase }),
        }),
    );

    // leave out a field whose value all the objects share
    return (
        <Show when={facet().values.length > 1}>
            <ObjectFilterFacet facet={facet()} />
        </Show>
    );
}
