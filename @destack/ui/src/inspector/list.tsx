import type { JsonCondition } from "@destack/db";
import { AsyncBoundary } from "../boundary/index.ts";
import {
    type Layout,
    type ObjectType,
    type QueryPhase,
    revision,
    REVISION_TIMELINE,
    tag,
    tagging,
} from "@destack/object";
import { isSameList, present, schema } from "@destack/schema";
import * as style from "@destack/style";
import { ObjectReference, ObjectTypeReference } from "@destack/sync";
import {
    type Accessor,
    createContext,
    createDeferred,
    createMemo,
    For,
    type JSX,
    LayoutCatalog,
    Loading,
    LocationList,
    type ScopeOptions,
    Show,
    untrack,
    useClient,
    useContext,
    useLocationState,
    useLocation,
    useObjectType,
    useQuery,
    useObjectRelations,
    useView,
} from "@destack/view";
import { Facet, FacetQuickFilter, FacetQuickLabel, FacetTag } from "../facet/index.ts";
import { useFrame } from "../frame/context.ts";
import { FrameHeader } from "../frame/index.ts";
import { HeaderIcon, HeaderTitle } from "../header/index.ts";
import { Icon } from "../icon/index.ts";
import { contentOr } from "../render/index.ts";
import { ItemGroup } from "../item/index.ts";
import { ObjectFilter, useObjectFilter } from "../object-filter/index.ts";
import { SkeletonText } from "../skeleton/index.ts";
import { ObjectLayoutTitle } from "../object-layout/index.ts";
import {
    ObjectFieldLabel,
    ObjectProperties,
    ObjectPropertiesTitle,
} from "../object-properties/index.ts";
import type { ObjectTagRow } from "../object-tags/index.ts";
import { RevisionList } from "../activity/index.ts";
import { Inspector, InspectorEmpty } from "./inspector.tsx";

/** The styles of a list's inspector. */
const styles = style.create({
    quick: {
        // take no room without a filter
        display: { default: null, ":empty": "none" },
    },
    tags: {
        // leave the heading out while every tag is
        display: { default: "none", ":has(button)": "flex" },
    },
});

/** The field of who created an object. */
const AUTHOR = "createdBy";

/** The most tags, as many as a facet shows before the person asks for all. */
const FEW_TAGS = 6;

/** The most objects whose changes show, as many as fit below the facets. */
const FEW_CHANGED = 10;

/** The most revisions read, two for each object. */
const FEW_REVISIONS = 20;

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
    /** The name of that layout. */
    readonly name: Accessor<string>;
    /** The filter in the page's address. */
    readonly filter: Accessor<JsonCondition>;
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
        this.filter = createMemo(() => this.catalog.readFilter(location().query.filter));
        this.phase = () => location().query.phase;
        this.layout = createMemo(() => {
            const [first] = this.catalog.layouts();
            const name = location().query.layout;

            return this.catalog.layout(name ?? present(first, `a layout of '${object.name}'`).name);
        });

        // read the layout's name
        this.name = () => this.layout().name;

        // count the objects the filter leaves, without the layout's groups
        const client = useClient({ object }, this.scoped());
        const totals = useQuery(() => {
            const { groupBy: _groupBy, ...ungrouped } = this.layout();

            return client.object.totals({
                layout: { ...ungrouped, totals: {} },
                ...this.where(this.filter()),
            });
        });
        this.count = createDeferred(() => totals().count());
    }

    /** Read where the list's objects live, by default where their type lives for the view. */
    scoped(): ScopeOptions {
        const scope = untrack(this.list).scope;

        return scope === undefined ? {} : { scope: () => scope };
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

/** Render the list the page around shows, by default its counts. */
export function InspectorList(properties: {
    /** The parts. */
    readonly children?: JSX.Element;
}): JSX.Element {
    // read the list, and its type anew for another type or scope alone
    const view = useView();
    const { state } = useLocationState();
    const list = createMemo((shown: LocationList | undefined) => state().list ?? shown);
    const listed = createMemo(list, {
        equals: (one, other) =>
            one === other ||
            (one !== undefined &&
                other !== undefined &&
                one.scope === other.scope &&
                ObjectTypeReference.key(one.object) === ObjectTypeReference.key(other.object)),
    });

    return (
        <Show when={listed()} keyed>
            {(shown) => {
                const type = useObjectType(
                    () => shown.object,
                    () => shown.scope ?? view().space,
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
                                        <InspectorListSections />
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

/** Render a list's counts, tags and last changes, below the sections of its page. */
export function InspectorListSections(properties: {
    /** The page's own sections. */
    readonly children?: JSX.Element;
}): JSX.Element {
    const { object } = useInspectorList();

    return (
        <Inspector>
            {/* The page's own sections */}
            <AsyncBoundary fallback={null}>{properties.children}</AsyncBoundary>

            {/* The list's sections, or one failure for all once the list fails */}
            <AsyncBoundary fallback={null}>
                <Loading fallback={null}>
                    <InspectorListEmpty isShown={!("children" in properties)} />
                </Loading>
                <InspectorListQuickFilters />
                <InspectorListFacets />
                <Show when={object.attaches(tagging)}>
                    <AsyncBoundary fallback={null}>
                        <ListTags />
                    </AsyncBoundary>
                </Show>
                <Show when={object.attaches(revision)}>
                    <AsyncBoundary fallback={null}>
                        <ListActivity />
                    </AsyncBoundary>
                </Show>
            </AsyncBoundary>
        </Inspector>
    );
}

/** Count the list, and render the line of an inspector for one without objects or a filter. */
function InspectorListEmpty(properties: {
    /** Whether the line shows, as it does without sections of the page. */
    readonly isShown: boolean;
}): JSX.Element {
    const state = useInspectorList();
    const isEmpty = () =>
        state.count() === 0 && Object.keys(state.filter()).length === 0 && properties.isShown;

    return (
        <Show when={isEmpty()}>
            <InspectorEmpty />
        </Show>
    );
}

/** Share a list with the parts inside. */
function InspectorListRoot(properties: {
    /** The list. */
    readonly state: InspectorListState;
    /** The parts. */
    readonly children: JSX.Element;
}): JSX.Element {
    // filter the list in the page's address
    const { state } = properties;
    const relations = useObjectRelations(() => state.object);
    const [, navigate] = useLocation(useFrame());
    const filter = (condition: JsonCondition) =>
        navigate({ query: { filter: untrack(() => state.catalog.writeFilter(condition)) } });

    return (
        <InspectorListContext value={state}>
            <ObjectFilter
                filters={state.object.filters(state.catalog.active(), relations())}
                value={state.filter()}
                onValueChange={filter}
            >
                {properties.children}
            </ObjectFilter>
        </InspectorListContext>
    );
}

/** Render the header of a list: its layout's icon and title. */
export function InspectorListHeader(): JSX.Element {
    const state = useInspectorList();
    const { object, layout } = state;

    return (
        <FrameHeader>
            <HeaderIcon>
                <Icon icon={layout().icon ?? object.declared.icon ?? "layers"} />
            </HeaderIcon>
            <HeaderTitle>
                <ObjectLayoutTitle query={state} />
            </HeaderTitle>
        </FrameHeader>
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
                        <InspectorListQuickFilter where={quick.where}>
                            <FacetQuickLabel filter={quick} />
                        </InspectorListQuickFilter>
                    </AsyncBoundary>
                )}
            </For>
        </ItemGroup>
    );
}

/** Render a quick filter that finds some of the list's objects, or that the filter has. */
function InspectorListQuickFilter(properties: {
    /** The condition of the quick filter. */
    readonly where: JsonCondition;
    /** The count that fills its bar, by default the list's. */
    readonly most?: number | undefined;
    /** What it is called. */
    readonly children: JSX.Element;
}): JSX.Element {
    // count the objects with it where the list's filter lacks it, else without it
    const state = useInspectorList();
    const client = useClient({ object: state.object }, state.scoped());
    const filter = useObjectFilter();
    const isPicked = () => filter.has(properties.where);
    const other = useQuery(() =>
        client.object.aggregate({
            layout: state.layout(),
            ...state.where(
                filter.beside(properties.where),
                ...(isPicked() ? [] : [properties.where]),
            ),
            values: { count: { function: "count" } },
        }),
    );
    const beside = () => other()[0]?.values["count"] ?? 0;
    const found = () => (isPicked() ? state.count() : beside());
    const all = () => (isPicked() ? beside() : state.count());

    // leave out one that finds nothing or everything, unless the filter has it
    const isShown = () => isPicked() || (found() > 0 && found() < all());

    return (
        <Show when={isShown()}>
            <FacetQuickFilter
                where={properties.where}
                count={found()}
                total={all()}
                most={properties.most}
            >
                {properties.children}
            </FacetQuickFilter>
        </Show>
    );
}

/** Render the list's objects counted by each field of its layout, a value filtering by it. */
export function InspectorListFacets(): JSX.Element {
    // list the fields people group the objects by, the type's properties first
    const state = useInspectorList();
    const relations = useObjectRelations(() => state.object);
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

    // count by the layout's facets, else by those fields, then the author, without the ones every object shares
    const counted = createMemo(
        () =>
            [
                ...(state.layout().facets ?? groupings()),
                ...(object.field(AUTHOR) === undefined ? [] : [AUTHOR]),
            ].filter((name) => !Object.hasOwn(state.list().within, name)),
        { equals: isSameList },
    );

    return (
        <For each={counted()}>
            {(name) => (
                <AsyncBoundary fallback={null}>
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
    const client = useClient({ object: state.object }, state.scoped());
    const filter = useObjectFilter();
    const facet = useQuery(() =>
        client.object.facet({
            name: properties.name,
            layout: state.layout(),
            ...state.where(filter.without(properties.name)),
        }),
    );

    // leave out a field whose value all the objects share
    const isShown = () => facet().values.length > 1;

    return (
        <Show when={isShown()}>
            <Facet facet={facet()} />
        </Show>
    );
}

/** A tag of a list's objects with how many have it. */
export interface InspectorListTag {
    /** The tag. */
    readonly tag: ObjectTagRow;
    /** How many objects have it. */
    readonly count: number;
}

/** Render tags as filters of the list, nothing without any. */
export function InspectorListTags(properties: {
    /** The tags, the most common first. */
    readonly tags: readonly InspectorListTag[];
}): JSX.Element {
    const state = useInspectorList();

    return (
        <Show when={properties.tags.length > 0}>
            <ObjectProperties xstyle={styles.tags}>
                <ObjectPropertiesTitle>
                    <ObjectFieldLabel object={state.object} name={tagging.plural} />
                </ObjectPropertiesTitle>
                <ItemGroup>
                    <For each={properties.tags} keyed={(each) => each.tag.id}>
                        {(each) => (
                            <InspectorListQuickFilter
                                most={properties.tags[0]?.count}
                                where={{ [tagging.plural]: { tag: { id: each().tag.id } } }}
                            >
                                <FacetTag tag={each().tag} />
                            </InspectorListQuickFilter>
                        )}
                    </For>
                </ItemGroup>
            </ObjectProperties>
        </Show>
    );
}

/** Read the most common tags of the list's type. */
function ListTags(): JSX.Element {
    // count the type's taggings by tag
    const state = useInspectorList();
    const { packageId, type } = state.object.typeReference;
    const client = useClient({ tagging, tag }, state.scoped());
    const counted = useQuery(() =>
        client.tagging.aggregate({
            where: { parent: { packageId, type } },
            groupBy: ["tag"],
            values: { count: { function: "count" } },
        }),
    );

    // read the most common
    const common = createMemo(() =>
        counted()
            .map(({ group, values }) => ({
                id: tag.identifier(ObjectReference.parse(group.tag).id),
                count: values["count"],
            }))
            .toSorted((one, other) => other.count - one.count)
            .slice(0, FEW_TAGS),
    );
    const ids = createMemo(() => common().map(({ id }) => id), { equals: isSameList });
    const rows = useQuery(() => client.tag.findMany({ where: { id: { in: [...ids()] } } }));
    const tags = () =>
        common().flatMap(({ id, count }) => {
            const row = rows().find((each) => each.id === id);

            return row === undefined ? [] : [{ tag: row, count }];
        });

    return <InspectorListTags tags={tags()} />;
}

/** Read the last revisions of the list's objects, without those of installations. */
function ListActivity(): JSX.Element {
    // skip what installations change by themselves
    const state = useInspectorList();
    const client = useClient({ object: state.object, revision }, state.scoped());

    // find the objects changed last, the same while their order stays
    const changed = useQuery(() =>
        client.object.findMany({
            layout: state.layout(),
            ...state.where(state.filter(), { [revision.plural]: REVISION_TIMELINE }),
            orderBy: { updatedAt: "desc" },
            limit: FEW_CHANGED,
        }),
    );
    const ids = createMemo(() => changed().map(({ id }) => schema.string().parse(id)), {
        equals: isSameList,
    });

    // read their revisions
    const revisions = useQuery(() =>
        client.revision.findMany({
            where: { ...REVISION_TIMELINE, parent: { id: { in: [...ids()] } } },
            orderBy: { endedAt: "desc", id: "desc" },
            limit: FEW_REVISIONS,
        }),
    );

    // leave the last count open where more objects or revisions follow
    const hasMore = () => changed().length === FEW_CHANGED || revisions().length === FEW_REVISIONS;

    return <RevisionList rows={revisions()} hasMore={hasMore()} />;
}
