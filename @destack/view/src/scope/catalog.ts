import {
    type BucketStart,
    Condition,
    Filter,
    type FilterOptions,
    type JsonCondition,
    type Search,
} from "@destack/db";
import {
    type Field,
    FlagSet,
    Place,
    type ObjectFacet,
    type ObjectGroup,
    type ObjectRow,
    type ObjectTotals,
    type ObjectType,
    Layout,
    LayoutArrangement,
    ObjectDisplay,
    layout,
    Property,
    property,
    type PropertyField,
    type QueryPhase,
} from "@destack/object";
import { DEFAULT_PAGE_LIMIT, type FindResult } from "@destack/object";
import { Random } from "@destack/environment";
import { type ObjectClient, type ObjectQuery, Submission } from "@destack/object/client";
import {
    canonicalize,
    JsonValue,
    MergePatch,
    type PlainDate,
    present,
    schema,
    type TimeScale,
    TimeZone,
} from "@destack/schema";
import { ObjectReference, ObjectTypeReference } from "@destack/sync";
import {
    type Accessor,
    createDeferred,
    createEffect,
    createMemo,
    createProjection,
    createSignal,
    onCleanup,
    type Signal,
    untrack,
} from "../solid/reactive.ts";
import { arrangements } from "../setting/arrangement.ts";
import { useEnvironment } from "../page/context.ts";
import { useLocale } from "../page/locale.ts";
import { useNow } from "../page/now.ts";
import {
    type InfiniteQueryAccessor,
    type QueryAccessor,
    useClient,
    useQuery,
    type ScopeOptions,
} from "./query.ts";
import { createLimit } from "./limit.ts";
import { ABSENT } from "../primitives/utils.ts";
import { useSetting } from "./scope.ts";
import type { LocationList } from "../location/location.ts";
import { useObjectRelations } from "./replica.ts";
import type { ViewQuery, ViewQueryChange } from "../declare/view.ts";
import { useOutlet, useOutletList } from "../location/outlet.tsx";
import { useLocationState } from "../location/state.ts";
import { useActions } from "../page/action.ts";

/** The letters a saved layout's name draws from, as a layout name allows. */
const LAYOUT_NAME_ALPHABET = "abcdefghijklmnopqrstuvwxyz0123456789";

/** The letters a saved layout's name draws: 36^8 names, far past a type's few dozen layouts. */
const LAYOUT_NAME_LETTERS = 8;

/** The displays that read the first objects of each group, and more as a person scrolls. */
const LIMITED_DISPLAYS: ReadonlySet<Layout["display"]["kind"]> = new Set([
    "list",
    "table",
    "board",
    "chart",
]);

/** A layout the space saved, as its queries find it. */
type LayoutRow = FindResult<typeof layout, typeof layout>;

/** A property the space defines, as its queries find it. */
type PropertyRow = FindResult<typeof property, typeof property>;

/** How a person arranges layouts, by key. */
export type LayoutArrangements = Readonly<Record<string, LayoutArrangement>>;

/** A change of a person's arrangements on its way to the setting. */
interface ArrangementChange {
    /** The arrangements the setting takes. */
    readonly next: LayoutArrangements;
    /** The arrangements shown until then. */
    readonly shown: LayoutArrangements;
    /** Whether the device has written them. */
    readonly isWritten: boolean;
}

/** The layouts a space keeps of a type, declared, saved and arranged, and its properties. */
export class LayoutCatalog {
    /** The type whose layouts it keeps. */
    readonly type: ObjectType;
    /** The layouts in order, each the same object while its name exists, its fields changing. */
    readonly layouts: Accessor<readonly Layout[]>;
    /** The fields of the type's properties in the space, archived ones too, for saved layouts. */
    readonly properties: Accessor<Readonly<Record<string, Field>>>;
    /** The fields of the active properties, which details show and new filters and groups offer. */
    readonly active: Accessor<Readonly<Record<string, Field>>>;
    /** The layouts as values: the declared, each saved one in place of its name's, as arranged. */
    readonly #arranged: Accessor<readonly Layout[]>;
    /** How the person arranges each layout, by key. */
    readonly #arrangements: Accessor<LayoutArrangements>;
    /** Set the person's arrangements in the page's installation, showing some until it arrives. */
    readonly #set: (next: LayoutArrangements, shown: LayoutArrangements) => Submission<unknown>;
    /** The randomness new properties draw their keys from. */
    readonly #random: Random;
    /** The space's properties of the type, archived ones too, each at its revision. */
    readonly #rows: Accessor<readonly PropertyRow[]>;
    /** The space's saved layouts of the type. */
    readonly #saved: Accessor<readonly LayoutRow[]>;
    /** Wait until every saved layout is read. */
    readonly #whole: Accessor<true>;
    /** How filters read and write the type's fields. */
    readonly #options: Accessor<FilterOptions>;
    /** Save the space's layouts and properties. */
    readonly #client: ObjectClient<{
        readonly layout: typeof layout;
        readonly property: typeof property;
    }>;

    /** Write the key of a layout's arrangement: the type's key and the layout's name. */
    static key(type: ObjectType, name: string): string {
        return `${ObjectTypeReference.key(type.typeReference)}/${name}`;
    }

    /** Follow a type's layouts, the saved ones and arrangements, the person's by default. */
    constructor(
        type: ObjectType,
        store?: readonly [
            Accessor<LayoutArrangements>,
            (next: LayoutArrangements) => Submission<unknown>,
        ],
    ) {
        // follow the space's saved layouts of the type
        this.type = type;
        this.#random = useEnvironment().random;
        const client = useClient({ layout, property });
        this.#client = client;
        const saved = useQuery(() => client.layout.findMany({ where: { of: type.typeReference } }));
        this.#saved = saved;
        this.#whole = createMemo(() => (saved.status() === "pending" ? ABSENT : true), {
            lazy: true,
        });

        // follow the space's properties of the type, archived ones too, and keep the active ones apart
        const properties = useQuery(() =>
            client.property.findMany({ where: { of: type.typeReference }, archived: "include" }),
        );
        this.#rows = properties;
        this.properties = createMemo(() => Property.fields(properties()));
        this.active = createMemo(() =>
            Property.fields(properties().filter((each) => each.archivedAt === null)),
        );

        // read how filters write the type's fields
        const relations = useObjectRelations(() => type);
        this.#options = createMemo(() => FlagSet.options(type, relations(), this.properties()), {
            lazy: true,
        });

        // follow the arrangements
        const [kept, set] = store ?? useSetting(arrangements);
        const [change, setChange] = createSignal<ArrangementChange | undefined>(undefined, {
            ownedWrite: true,
        });
        const arrived = createMemo((earlier: ArrangementChange | undefined) => {
            // find the change the setting has, or had once
            const current = change();
            const isArrived =
                current !== undefined &&
                (current === earlier ||
                    (current.isWritten && JsonValue.equals(kept(), current.next)));

            return isArrived ? current : undefined;
        });
        this.#arrangements = () => {
            const current = change();

            return current === undefined || current === arrived() ? kept() : current.shown;
        };
        this.#set = (next, shown) => {
            // show some until the setting arrives or its home answers
            const submission = set(next);
            const sent: ArrangementChange = { next, shown, isWritten: false };
            const written: ArrangementChange = { ...sent, isWritten: true };
            setChange(sent);
            submission.predicted.then(
                () => setChange((current) => (current === sent ? written : current)),
                () => undefined,
            );
            const end = () =>
                setChange((current) =>
                    current === sent || current === written ? undefined : current,
                );
            submission.then(end, end);

            return submission;
        };

        // list the layouts as the person sees them
        this.#arranged = createMemo(
            () => {
                // read the saved layouts over the type's, each replacing the one of its name
                const listed = this.#listed();

                // arrange each as the person did, else as it is
                const own = this.#arrangements();
                const arranged = listed.map((each) => {
                    const arrangement = own[this.#keyOf(each.name)];

                    return arrangement === undefined
                        ? each
                        : LayoutArrangement.apply(each, arrangement);
                });

                // draw a layout without its display as the type declares it
                const offered = new Set(type.displays.map((each) => each.kind));

                return arranged.map((each): Layout => {
                    const declared =
                        type.layouts.find(({ name }) => name === each.name) ?? type.layout;

                    return type.fit(
                        offered.has(each.display.kind)
                            ? each
                            : { ...each, display: declared.display },
                    );
                });
            },
            { equals: (one, other) => canonicalize(one) === canonicalize(other) },
        );

        // keep one object for each name
        const layouts = createProjection<readonly Layout[]>(() => this.#arranged(), [], {
            key: "name",
        });
        this.layouts = () => layouts;
    }

    /** Read the text of a filter as a condition. */
    readFilter(text: string | undefined): JsonCondition {
        return text === undefined ? {} : Filter.parse(text, this.#options());
    }

    /** Write a condition as the text of a filter. */
    writeFilter(condition: JsonCondition): string | undefined {
        const text = Filter.format(condition, this.#options());

        return text === "" ? undefined : text;
    }

    /** Reference the layout the space saved under a name, absent for a declared one. */
    saved(name: string): ObjectReference | undefined {
        const row = this.#saved().find((each) => each.name === name);

        return row === undefined ? undefined : layout.reference(row.scope, row.id);
    }

    /** Find a layout by its name, refusing one the type lacks. */
    layout(name: string): Layout {
        return present(
            this.#arranged().find((each) => each.name === name),
            `layout '${name}'`,
        );
    }

    /** Read the title of the layout an address picks, absent for a type's undeclared default. */
    title(picked: string | undefined): Layout["title"] | undefined {
        const { name, title } = this.shown(picked);
        const { layout: first, presentation } = this.type;

        return presentation.layouts === undefined && name === first.name ? undefined : title;
    }

    /** Find the layout an address shows: the one it picks, else the first. */
    shown(picked: string | undefined): Layout {
        // find the picked one
        const layouts = this.#arranged();
        const found = layouts.find((each) => each.name === picked);

        // wait for one the device lacks
        if (found === undefined && picked !== undefined) {
            this.#whole();
        }

        return present(found ?? layouts[0], `a layout of '${this.type.name}'`);
    }

    /** Report whether the person arranged a layout their own way. */
    isArranged(name: string): boolean {
        return this.#arrangements()[this.#keyOf(name)] !== undefined;
    }

    /** List the layouts of the type under those the space saved. */
    #listed(): readonly Layout[] {
        return Layout.under(this.type.layouts, this.#saved());
    }

    /** Read how the person arranges a changed layout, without the groups its display chose. */
    arrangement(changed: Layout): LayoutArrangement {
        // group the layout before the change as the new display draws
        const { name, display } = changed;
        const fitted = this.type.fit({ ...this.layout(name), display });
        const listed = this.#listed().find((each) => each.name === name);
        const own =
            this.#arrangements()[this.#keyOf(name)] ??
            LayoutArrangement.of(present(listed, `layout '${name}'`));

        // restore the groups and the order that the person did not change
        const next = LayoutArrangement.of(changed);
        const isChosen = (key: "groupBy" | "orderBy") =>
            canonicalize(schema.defined({ [key]: next[key] })) !==
            canonicalize(schema.defined({ [key]: fitted[key] }));

        return LayoutArrangement.parse(
            schema.defined({
                ...next,
                groupBy: isChosen("groupBy") ? next.groupBy : own.groupBy,
                orderBy: isChosen("orderBy") ? next.orderBy : own.orderBy,
            }),
        );
    }

    /** Arrange a layout as the person changed it, for them alone, in the page's installation. */
    arrange(changed: Layout): Submission<unknown> {
        // set every arrangement again in the page's installation, this layout's replaced whole
        const kept = this.#arrangements();
        const next = { ...kept, [this.#keyOf(changed.name)]: this.arrangement(changed) };

        return this.#set(next, next);
    }

    /** Drop the person's arrangement of a layout, showing it as the space keeps it again. */
    reset(name: string): Submission<unknown> {
        const next = this.#without(name);

        return this.#set(next, next);
    }

    /** List the person's arrangements of the other layouts. */
    #without(name: string): LayoutArrangements {
        const key = this.#keyOf(name);

        return Object.fromEntries(
            Object.entries(this.#arrangements()).filter(([each]) => each !== key),
        );
    }

    /** Keep a layout as the person arranged it for everyone in the space, then drop their own. */
    share(name: string): Submission<unknown> {
        // save the layout as arranged over the space's layout of its name, or as a new saved layout
        const { name: kept, title, ...shown } = this.layout(name);
        const row = this.#saved().find((each) => each.name === kept);
        const saved =
            row === undefined
                ? this.#client.layout.create({
                      of: this.type.typeReference,
                      name: kept,
                      title,
                      layout: shown,
                  })
                : this.#client.layout.update({
                      id: row.id,
                      title,
                      layout: MergePatch.diff(
                          Layout.content,
                          Layout.content.parse(row.layout),
                          shown,
                      ),
                  });

        // drop the person's own, answered once the home took both
        const reset = this.#set(this.#without(name), this.#arrangements());

        return new Submission(
            Promise.all([saved.predicted, reset.predicted]),
            Promise.all([saved, reset]),
        );
    }

    /** Save a layout as the person sees it under a new title, then drop their own. */
    saveAs(name: string, title: string): Submission<string> {
        // draw a name of its own, and title it with the person's text
        const letters = Array.from(
            { length: LAYOUT_NAME_LETTERS },
            () => LAYOUT_NAME_ALPHABET[Random.int(this.#random, LAYOUT_NAME_ALPHABET.length)],
        );
        const next = `l${letters.join("")}`;
        const { name: _name, title: _title, ...shown } = this.layout(name);

        // save it, and drop the person's own of the layout it came from
        const saved = this.#client.layout.create({
            of: this.type.typeReference,
            name: next,
            title,
            layout: shown,
        });
        const reset = this.#set(this.#without(name), this.#arrangements());

        // answer the new name once the home took both
        return new Submission(
            Promise.all([saved.predicted, reset.predicted]).then(() => next),
            Promise.all([saved, reset]).then(() => next),
        );
    }

    /** Add a property to the type's objects in the space, answering its new key. */
    addProperty(name: string, field: PropertyField): Submission<string> {
        // create it under a new key
        const key = Property.key(this.#random);
        const created = this.#client.property.create({
            of: this.type.typeReference,
            key,
            name,
            field,
        });

        return new Submission(
            created.predicted.then(() => key),
            Promise.resolve(created).then(() => key),
        );
    }

    /** Read a property of the type in the space by its key. */
    property(key: string): PropertyRow {
        return present(
            this.#rows().find((each) => each.key === key),
            `property '${key}'`,
        );
    }

    /** Key a layout of the type for the person's arrangement. */
    #keyOf(name: string): string {
        return LayoutCatalog.key(this.type, name);
    }
}

/** What a query of a layout reads its objects through, such as a collection of the client. */
export interface LayoutSource<Row extends ObjectRow> {
    /** Group the objects a layout shows. */
    readonly groups: (options: {
        readonly layout: Layout;
        readonly where: JsonCondition;
        readonly phase?: QueryPhase;
        readonly window?: TimeScale;
        readonly limit?: number;
    }) => ObjectQuery<readonly ObjectGroup<Row>[]>;
    /** Measure the totals of the objects a layout shows. */
    readonly totals: (options: {
        readonly layout: Layout;
        readonly where: JsonCondition;
        readonly phase?: QueryPhase;
        readonly window?: TimeScale;
    }) => ObjectQuery<ObjectTotals>;
    /** Count the objects a layout shows by each value of a field. */
    readonly facet: (options: {
        readonly layout: Layout;
        readonly name: string;
        readonly where: JsonCondition;
        readonly phase?: QueryPhase;
        readonly window?: TimeScale;
    }) => ObjectQuery<ObjectFacet>;
    /** Count the objects a layout shows in each bucket of a number or time, by its start. */
    readonly countBy: (options: {
        readonly layout: Layout;
        readonly name: string;
        readonly starts: readonly number[];
        readonly where: JsonCondition;
        readonly phase?: QueryPhase;
    }) => ObjectQuery<ReadonlyMap<number, number>>;
    /** Measure the totals of a layout in each bucket of a time or date, by its start. */
    readonly totalsBy: <Start extends BucketStart>(options: {
        readonly layout: Layout;
        readonly name: string;
        readonly starts: readonly Start[];
        readonly where: JsonCondition;
        readonly phase?: QueryPhase;
    }) => ObjectQuery<ReadonlyMap<Start, ObjectTotals>>;
}

/** Read the objects of a type known only at run time, in the view's scope or a given one. */
export function useLayoutSource(
    object: ObjectType,
    options: ScopeOptions = {},
): LayoutSource<ObjectRow> {
    const client = useClient({ objects: object }, options);

    // oxlint-disable-next-line typescript/consistent-type-assertions, typescript/no-unsafe-type-assertion -- every stored row has the id and scope a type known only at run time leaves out
    return client.objects as unknown as LayoutSource<ObjectRow>;
}

/** The properties of the objects a route or a section shows. */
export interface LayoutQueryProperties {
    /** The layouts of the type. */
    readonly catalog: LayoutCatalog;
    /** The condition every object it shows meets, such as being in a project, none for all. */
    readonly within: JsonCondition;
    /** The condition of objects it lists beside those within, which no count has. */
    readonly beside?: JsonCondition | undefined;
    /** The scope the source reads, absent for the one the type lives in for the view. */
    readonly scope?: string;
    /** Where the list reads the query, by default the address. */
    readonly location?: LayoutLocation;
}

/** Where a list reads and changes the query. */
export interface LayoutLocation {
    /** The query. */
    readonly query: Accessor<Pick<ViewQuery, "layout" | "filter" | "phase" | "day">>;
    /** Change the query. */
    readonly navigate: (query: Pick<ViewQueryChange, "layout" | "filter" | "day">) => void;
}

/** Read where the address of the nearest outlet is. */
function useLayoutLocation(): LayoutLocation {
    const [location, navigate] = useOutlet();

    return { query: () => location().query, navigate: (query) => navigate({ query }) };
}

/** The objects a person selected in a list, such as those of a chart's bar. */
export interface LayoutSelection {
    /** The field the objects share. */
    readonly field: string;
    /** The condition the objects meet. */
    readonly where: JsonCondition;
    /** What the objects are, such as the day. */
    readonly title: string;
}

/** The objects a route or a section shows: by a layout, filtered, within a condition. */
export class LayoutQuery<Row extends ObjectRow> {
    /** The layouts of the type. */
    readonly catalog: LayoutCatalog;
    /** The layout's groups of the objects shown, and whether the replica has them whole. */
    readonly groups: QueryAccessor<readonly ObjectGroup<Row>[]>;
    /** The totals of the objects shown, measured once something reads them. */
    readonly totals: QueryAccessor<ObjectTotals>;
    /** The first object within, whatever the layout and the person's filter, none without any. */
    readonly #first: QueryAccessor<readonly ObjectGroup<Row>[]>;
    /** The person's filter. */
    readonly filter: Accessor<JsonCondition>;
    /** The properties it follows. */
    readonly #properties: LayoutQueryProperties;
    /** What it reads the objects through. */
    readonly #source: LayoutSource<Row>;
    /** Where the list reads the query. */
    readonly #location: LayoutLocation;
    /** The objects a person selected, and how the list showed them. */
    readonly #selection: Signal<
        { readonly key: string; readonly selection: LayoutSelection } | undefined
    >;
    /** The time a calendar shows, absent until it reports one. */
    readonly #window: Accessor<TimeScale | undefined>;
    /** Replace the time a calendar shows. */
    readonly #setWindow: (window: TimeScale) => void;
    /** The name of the layout shown: the address's, else the catalog's first. */
    readonly name: Accessor<string>;
    /** The lifecycle phase whose objects alone it shows, none for the live. */
    readonly phase: Accessor<QueryPhase | undefined>;
    /** Whether the list is the page's own, rather than a section's. */
    #isPage: boolean;
    /** Show the list as the page's own. */
    readonly #register: () => void;
    /** How many objects of each group it reads. */
    readonly #limit: ReturnType<typeof createLimit>;

    /** Follow the objects within, filtered as the person filters them, in the layout's groups. */
    constructor(source: LayoutSource<Row>, properties: LayoutQueryProperties) {
        // follow how far the person read the list
        const { key, state, change, changeOnFlush } = useLocationState();
        const object = untrack(() => properties.catalog.type.typeReference);
        const isOwn = (list: LocationList) =>
            ObjectTypeReference.key(list.object) === ObjectTypeReference.key(object) &&
            list.scope === properties.scope &&
            canonicalize(list.within) === canonicalize(properties.within);
        const pageList = () => [state().list ?? []].flat().find(isOwn);
        const list = () => pageList() ?? state().sections.find(isOwn);
        const listed = (): LocationList => {
            const { scope, within } = properties;

            return { object, ...(scope === undefined ? {} : { scope }), within };
        };
        this.catalog = properties.catalog;
        this.#properties = properties;
        this.#source = source;
        this.#isPage = false;

        // write the list as the page's own, else among its sections, where equal ones share it
        const write = (next: LocationList) => {
            const { sections } = untrack(state);
            const others = sections.filter((each) => !untrack(() => isOwn(each)));
            change(this.#isPage ? { list: next } : { sections: [...others, next] });
        };

        // follow what a person selects
        this.#selection = createSignal<
            { readonly key: string; readonly selection: LayoutSelection } | undefined
        >(undefined, { ownedWrite: true });

        // follow the time a calendar shows
        const [window, setWindow] = createSignal<TimeScale | undefined>(undefined, {
            ownedWrite: true,
        });
        this.#window = window;
        this.#setWindow = (each) => void setWindow(each);

        // read and write the layout where the list is, by default in the nearest outlet's address
        const location = properties.location ?? useLayoutLocation();
        this.#location = location;
        this.filter = createMemo(() => this.catalog.readFilter(location.query().filter), {
            equals: (one, other) => canonicalize(one) === canonicalize(other),
        });
        this.name = createMemo(() => this.catalog.shown(location.query().layout).name);
        this.phase = createMemo(() => location.query().phase);

        // show the list as the page's own, except in a phase, which the entry does not state
        this.#register = () => {
            // write the list as the page's own from here on
            this.#isPage = true;
            const isLive = createMemo(() => this.phase() === undefined);
            useOutletList(isLive);

            // write it once the page shows no list or another
            createEffect(
                () => ({
                    key: key(),
                    within: canonicalize(properties.within),
                    isLive: isLive(),
                }),
                (shown) => {
                    if (shown.isLive && untrack(pageList) === undefined) {
                        changeOnFlush({ list: untrack(listed) });
                    }
                },
            );
        };

        // place a saved layout as current once it loads, so the shell can star it
        const actions = useActions();
        const saved = createDeferred(() => this.catalog.saved(this.name()), {
            loadingValue: undefined,
        });
        onCleanup(
            actions.place(() => {
                const current = properties.location === undefined ? saved() : undefined;

                return current === undefined ? new Place() : Place.current(current);
            }),
        );

        // follow the layout's groups of the objects, and their totals
        const groups = (limit: number) =>
            source.groups({
                layout: this.#queryLayout(),
                where: {
                    AND: [this.filter(), this.selection()?.where ?? {}, this.#listed()],
                },
                ...this.#phased(),
                ...this.#windowed(),
                ...(this.#isLimited() ? { limit } : {}),
            });
        this.#limit = createLimit(() => groups(DEFAULT_PAGE_LIMIT), {
            stored: {
                read: () => list()?.limit,
                write: (limit) => {
                    if (untrack(this.phase) === undefined) {
                        write({ ...untrack(() => list() ?? listed()), limit });
                    }
                },
            },
        });
        const read = useQuery(() => groups(this.#limit.limit()));

        // split the rows by today's days
        const { clock } = useEnvironment();
        const now = useNow("day");
        const locale = useLocale();
        const today = createMemo(() => TimeZone.date(locale().timeZone, now() ?? clock.now()));
        const split = createMemo(() => {
            // leave the groups of values as read
            const arrangement = this.layout();
            const listing = read();

            return Layout.period(arrangement) === undefined
                ? listing
                : Layout.split(
                      arrangement,
                      listing.flatMap((group) => group.rows),
                      today(),
                      locale(),
                  );
        });
        this.groups = Object.assign(() => split(), { status: read.status, ready: read.ready });
        this.totals = lazy(() =>
            useQuery(() =>
                source.totals({
                    layout: this.#queryLayout(),
                    where: this.filtered(),
                    ...this.#phased(),
                    ...this.#windowed(),
                }),
            ),
        );

        // read one object of the layout on demand, without its condition and groups
        this.#first = lazy(() =>
            useQuery(() => {
                const {
                    where: _where,
                    groupBy: _groupBy,
                    completed: _completed,
                    ...shown
                } = this.layout();

                return source.groups({
                    layout: { ...shown, children: "flat", totals: {} },
                    where: this.#listed(),
                    ...this.#phased(),
                    limit: 1,
                });
            }),
        );
    }

    /** Count the objects within by each value of a field, under the given filter. */
    facet(name: string, filter: JsonCondition): ObjectQuery<ObjectFacet> {
        return this.#source.facet({
            layout: this.#queryLayout(),
            name,
            where: { AND: [filter, this.#properties.within] },
            ...this.#phased(),
            ...this.#windowed(),
        });
    }

    /** Count the objects within that meet a filter in each bucket, none before the first. */
    countBy(
        name: string,
        starts: readonly number[],
        filter: JsonCondition,
    ): ObjectQuery<ReadonlyMap<number, number>> {
        return this.#source.countBy({
            layout: this.#queryLayout(),
            name,
            starts,
            where: { AND: [filter, this.#properties.within] },
            ...this.#phased(),
        });
    }

    /** Measure the totals of each bucket of a time or date, of its groups by value too. */
    totalsBy<Start extends BucketStart>(
        name: string,
        starts: readonly Start[],
    ): ObjectQuery<ReadonlyMap<Start, ObjectTotals>> {
        // group by the values beside the time
        const groupBy = (this.layout().groupBy ?? []).filter(({ by }) => by === "value");

        return this.#source.totalsBy({
            layout: { ...this.#queryLayout(), groupBy },
            name,
            starts,
            where: { AND: [this.filter(), this.#properties.within] },
            ...this.#phased(),
        });
    }

    /** Show the objects in a time, as a calendar reports it moving. */
    setWindow(window: TimeScale): void {
        this.#setWindow(window);
    }

    /** Read the layout to query by, flat and ungrouped for a calendar and a timeline. */
    #queryLayout(): Layout {
        const { groupBy: _groupBy, ...ungrouped } = this.layout();

        return ObjectDisplay.isTimed(ungrouped.display)
            ? { ...ungrouped, children: "flat" }
            : this.layout();
    }

    /** Report whether it reads the first objects of each group alone. */
    #isLimited(): boolean {
        const query = this.#queryLayout();

        return (
            LIMITED_DISPLAYS.has(query.display.kind) &&
            this.catalog.type.isLimitable(Layout.values(query))
        );
    }

    /** Make it the list of the page around, while the component that calls lives. */
    register(): void {
        this.#register();
    }

    /** Read whether a group, or one inside it, may have more objects, and how to read them. */
    more(
        group: ObjectGroup<Row>,
    ): Pick<InfiniteQueryAccessor<Row>, "hasNext" | "isFetching" | "fetchNext"> {
        const { limit, double } = this.#limit;

        // read on from the last group
        const isFull = () => {
            const groups = this.groups();
            const count = groups.reduce((sum, each) => sum + each.rows.length, 0);

            return Layout.period(this.layout()) === undefined
                ? group.leaves().some((each) => each.rows.length >= limit())
                : group.key === groups.at(-1)?.key && count >= limit();
        };

        return {
            hasNext: () => this.#isLimited() && isFull(),
            isFetching: () => this.groups.status() === "pending",
            fetchNext: double,
        };
    }

    /** Read the time a calendar shows, none for other displays. */
    #windowed(): { readonly window?: TimeScale } {
        const { kind } = this.layout().display;
        const window = this.#window();

        return kind === "calendar" && window !== undefined ? { window } : {};
    }

    /** Read the phase as a read's option, none for the live objects. */
    #phased(): { readonly phase?: QueryPhase } {
        const phase = this.phase();

        return phase === undefined ? {} : { phase };
    }

    /** Read the layout shown: flat in a phase, newest deleted first in the trash. */
    layout(): Layout {
        // read the layout the address picks, as the live objects show it
        const picked = this.catalog.layout(this.name());
        const phase = this.phase();
        if (phase === undefined) {
            return picked;
        }

        // list a phase's objects flat and ungrouped
        const { groupBy: _groupBy, ...ungrouped } = picked;
        const listed: Layout = { ...ungrouped, display: { kind: "list" }, children: "flat" };
        if (phase !== "trashed") {
            return listed;
        }

        // show and sort by when each object was deleted, in place of its record times
        const { type } = this.catalog;
        const fields = (picked.fields ?? []).filter((name) => !type.isRecordTime(name));

        return { ...listed, orderBy: { deletedAt: "desc" }, fields: [...fields, "deletedAt"] };
    }

    /** Read the condition of the objects within, as the person filters them. */
    filtered(): JsonCondition {
        return { AND: [this.filter(), this.#properties.within] };
    }

    /** Read the text its condition searches the objects for. */
    search(): Search {
        return Condition.search(this.filtered());
    }

    /** Read the condition of the objects within and those listed beside them. */
    #listed(): JsonCondition {
        const { within, beside } = this.#properties;

        return beside === undefined ? within : { OR: [within, beside] };
    }

    /** Count the objects shown. */
    count(): number {
        return this.totals().count();
    }

    /** Report whether no object exists within, whatever the layout and the person's filter. */
    isNone(): boolean {
        // answer from the rows on the page
        if (this.groups().some((group) => group.leaves().some((leaf) => leaf.rows.length > 0))) {
            return false;
        }

        return this.#first().every((group) => group.rows.length === 0);
    }

    /** Report whether it shows nothing: no objects, days or empty groups the layout keeps. */
    isEmpty(): boolean {
        // leave the days of a calendar and a selection shown, whatever they have
        const shown = this.layout();
        if (shown.display.kind === "calendar" || this.selection() !== undefined) {
            return false;
        }

        // count the empty groups of a whole layout as shown, such as a board's columns
        const isKept =
            (shown.groupBy ?? []).length > 0 &&
            Layout.showsEmptyGroups(shown) &&
            this.groups.status() === "complete";

        return (
            this.groups().every((group) => group.rows.length === 0) &&
            !(isKept && this.groups().length > 0)
        );
    }

    /** List the fields of a row, without those all rows share. */
    fields(): readonly string[] {
        // put a timeline's times first
        const { fields = [], display } = this.layout();
        const times = this.catalog.type.timed?.inputs ?? [];
        const shown = display.kind === "timeline" ? [...new Set([...times, ...fields])] : fields;

        return shown.filter((name) => !Object.hasOwn(this.#properties.within, name));
    }

    /** Show the objects by another layout, by its name. */
    pick(name: string): void {
        this.#location.navigate({ layout: name });
    }

    /** Read the day its calendar shows, none for today. */
    day(): PlainDate | undefined {
        return this.#location.query().day;
    }

    /** Show another day on its calendar. */
    setDay(day: PlainDate): void {
        this.#location.navigate({ day });
    }

    /** Read the objects the list shows alone, none once the filter or the layout changes. */
    selection(): LayoutSelection | undefined {
        const [selected] = this.#selection;
        const shown = selected();

        return shown?.key === this.#shownKey() ? shown.selection : undefined;
    }

    /** List the objects of a selection alone, and all without one, while the totals stay whole. */
    select(selection: LayoutSelection | undefined): void {
        const [, setSelected] = this.#selection;
        const key = untrack(() => this.#shownKey());
        setSelected(selection === undefined ? undefined : { key, selection });
    }

    /** Write how the list shows the objects, equal while a selection stays. */
    #shownKey(): string {
        const { display, groupBy = [] } = this.layout();

        return JSON.stringify([this.name(), this.phase() ?? null, this.filter(), display, groupBy]);
    }

    /** Replace the person's filter. */
    setFilter(condition: JsonCondition): void {
        this.#location.navigate({ filter: untrack(() => this.catalog.writeFilter(condition)) });
    }
}

/** Follow a query from its first read on, by its last value until its next. */
function lazy<Value>(follow: () => QueryAccessor<Value>): QueryAccessor<Value> {
    const followed = createMemo(() => deferred(follow()), { lazy: true });

    return Object.assign(() => followed()(), {
        status: () => followed().status(),
        ready: () => followed().ready(),
    });
}

/** Read a query by its last value until its next, while the rest of the page moves on. */
function deferred<Value>(query: QueryAccessor<Value>): QueryAccessor<Value> {
    return Object.assign(
        createDeferred(() => query()),
        { status: query.status, ready: query.ready },
    );
}
