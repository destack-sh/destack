import type { JsonCondition } from "@destack/db";
import {
    type Field,
    type ObjectGroup,
    type ObjectRow,
    type ObjectTotals,
    type ObjectType,
    ObjectView,
    ObjectViewArrangement,
    objectView,
    Property,
    property,
    type PropertyField,
} from "@destack/object";
import type { FindResult } from "@destack/object";
import type { Random } from "@destack/environment";
import { type ObjectClient, type ObjectQuery, Submission } from "@destack/object/client";
import { type Identifier, present, schema } from "@destack/schema";
import { ObjectTypeReference } from "@destack/sync";
import { type Accessor, createMemo, createSignal } from "../solid/reactive.ts";
import { objectViews } from "../setting/view.ts";
import { useEnvironment, useView } from "../page/context.ts";
import { type QueryAccessor, useClient, useQuery } from "./query.ts";
import { type SettingState, useSetting } from "./scope.ts";
import { useOutlet } from "../location/outlet.tsx";

/** A view the space saved, as its queries find it. */
type ObjectViewRow = FindResult<typeof objectView, typeof objectView>;

/** The views a space keeps of a type, declared, saved and arranged, and its properties. */
export class ObjectViewCatalog {
    /** The type whose views it keeps. */
    readonly type: ObjectType;
    /** The views in order, a saved one replacing the declared one of its name, each as arranged. */
    readonly views: Accessor<readonly ObjectView[]>;
    /** The fields of the type's properties in the space, archived ones too, for saved views. */
    readonly properties: Accessor<Readonly<Record<string, Field>>>;
    /** The fields of the active properties, which details show and new filters and groups offer. */
    readonly active: Accessor<Readonly<Record<string, Field>>>;
    /** The type's key, which saved views and arrangements refer to it by. */
    readonly #key: string;
    /** How the person arranges each view, by key. */
    readonly #arrangements: Accessor<Readonly<Record<string, ObjectViewArrangement>>>;
    /** Set the person's values of settings, as their own scope keeps them. */
    readonly #set: SettingState<typeof objectViews.definition.schema>[1];
    /** The page's installation, where the person's arrangement of its views applies. */
    readonly #installation: Accessor<Identifier<"installation">>;
    /** The randomness new properties draw their keys from. */
    readonly #random: Random;
    /** The space's saved views of the type. */
    readonly #saved: Accessor<readonly ObjectViewRow[]>;
    /** Save the space's views and properties. */
    readonly #client: ObjectClient<{
        readonly objectView: typeof objectView;
        readonly property: typeof property;
    }>;

    /** Follow a type's views, the space's saved ones, and the person's arrangements. */
    constructor(type: ObjectType) {
        // follow the space's saved views of the type
        this.type = type;
        this.#key = ObjectTypeReference.key(type.typeReference);
        this.#random = useEnvironment().random;
        const client = useClient({ objectView, property });
        this.#client = client;
        this.#saved = useQuery(() =>
            client.objectView.findMany({ where: { of: type.typeReference } }),
        );

        // follow the space's properties of the type, archived ones too, and keep the active ones apart
        const properties = useQuery(() =>
            client.property.findMany({ where: { of: type.typeReference }, archived: "include" }),
        );
        this.properties = createMemo(() => Property.fields(properties()));
        this.active = createMemo(() =>
            Property.fields(properties().filter((each) => each.archivedAt === null)),
        );

        // follow the person's arrangement of them
        const [kept, set] = useSetting(objectViews);
        this.#arrangements = kept;
        this.#set = set;
        const context = useView();
        this.#installation = () => schema.identifier("installation").parse(context().installation);

        // list the views as the person sees them
        this.views = createMemo(() => {
            // read the saved views over the type's, each replacing the one of its name
            const declared = type.views;
            const stored = this.#saved().map((row): ObjectView => ({
                name: row.name,
                ...row.view,
            }));
            const names = new Set(declared.map((view) => view.name));
            const listed = [
                ...declared.map((view) => stored.find((own) => own.name === view.name) ?? view),
                ...stored.filter((own) => !names.has(own.name)),
            ];

            // arrange each as the person did, else as it is
            const arrangements = this.#arrangements();

            return listed.map((view) => {
                const arrangement = arrangements[this.#keyOf(view.name)];

                return arrangement === undefined
                    ? view
                    : ObjectViewArrangement.apply(view, arrangement);
            });
        });
    }

    /** Find a view by its name, refusing one the type lacks. */
    view(name: string): ObjectView {
        return present(
            this.views().find((view) => view.name === name),
            `view '${name}'`,
        );
    }

    /** Report whether the person arranged a view their own way. */
    isArranged(name: string): boolean {
        return this.#arrangements()[this.#keyOf(name)] !== undefined;
    }

    /** Arrange a view as the person changed it, for them alone, in the page's installation. */
    arrange(view: ObjectView): Submission<unknown> {
        // set every arrangement again in the page's installation, this view's replaced whole
        const arrangements = this.#arrangements();
        const changed = {
            ...arrangements,
            [this.#keyOf(view.name)]: ObjectViewArrangement.of(view),
        };

        return this.#set(changed, { installation: this.#installation() });
    }

    /** Drop the person's arrangement of a view, showing it as the space keeps it again. */
    reset(name: string): Submission<unknown> {
        // set every other arrangement again in the page's installation
        const key = this.#keyOf(name);
        const others = Object.fromEntries(
            Object.entries(this.#arrangements()).filter(([each]) => each !== key),
        );

        return this.#set(others, { installation: this.#installation() });
    }

    /** Keep a view as the person arranged it for everyone in the space, then drop their own. */
    share(name: string): Submission<unknown> {
        // save the view as arranged over the space's view of its name, or as a new saved view
        const { name: kept, ...view } = this.view(name);
        const row = this.#saved().find((each) => each.name === kept);
        const saved =
            row === undefined
                ? this.#client.objectView.create({ of: this.type.typeReference, name: kept, view })
                : this.#client.objectView.update({ id: row.id, view });

        // drop the person's own, answered once the home took both
        const reset = this.reset(name);

        return new Submission(
            Promise.all([saved.predicted, reset.predicted]),
            Promise.all([saved, reset]),
        );
    }

    /** Save a view under a new name and title for everyone in the space. */
    save(view: ObjectView): Submission<unknown> {
        const { name, ...stored } = view;

        return this.#client.objectView.create({ of: this.type.typeReference, name, view: stored });
    }

    /** Add a property to the type's objects in the space, under a key of its own. */
    addProperty(name: string, field: PropertyField): Submission<unknown> {
        return this.#client.property.create({
            of: this.type.typeReference,
            key: Property.key(this.#random),
            name,
            field,
        });
    }

    /** Key a view of the type for the person's arrangement. */
    #keyOf(name: string): string {
        return `${this.#key}/${name}`;
    }
}

/** What a query of a view reads its objects through, such as a collection of the page's client. */
export interface ObjectViewSource<Row extends ObjectRow> {
    /** Group the objects a view shows. */
    readonly groups: (options: {
        readonly view: ObjectView;
        readonly where: JsonCondition;
    }) => ObjectQuery<readonly ObjectGroup<Row>[]>;
    /** Measure the totals of the objects a view shows. */
    readonly totals: (options: {
        readonly view: ObjectView;
        readonly where: JsonCondition;
    }) => ObjectQuery<ObjectTotals>;
}

/** The properties of the objects a screen or a section shows. */
export interface ObjectViewQueryProperties {
    /** The views of the type. */
    readonly catalog: ObjectViewCatalog;
    /** The condition every object it shows meets, such as being in a project, none for all. */
    readonly within: JsonCondition;
}

/** The objects a screen or a section shows: by a view, filtered, within a condition. */
export class ObjectViewQuery<Row extends ObjectRow> {
    /** The views of the type. */
    readonly catalog: ObjectViewCatalog;
    /** The view's groups of the objects shown, and whether the replica has them whole. */
    readonly groups: QueryAccessor<readonly ObjectGroup<Row>[]>;
    /** The totals of the objects shown. */
    readonly totals: QueryAccessor<ObjectTotals>;
    /** The totals of all objects within, whatever the view and the person's filter. */
    readonly all: QueryAccessor<ObjectTotals>;
    /** The person's filter. */
    readonly filter: Accessor<JsonCondition>;
    /** The properties it follows. */
    readonly #properties: ObjectViewQueryProperties;
    /** The address of the nearest outlet, which picks the view, and its navigation. */
    readonly #outlet: ReturnType<typeof useOutlet>;
    /** Replace the person's filter. */
    readonly #setFilter: (condition: JsonCondition) => void;

    /** Follow the objects within, filtered as the person filters them, in the view's groups. */
    constructor(source: ObjectViewSource<Row>, properties: ObjectViewQueryProperties) {
        // follow the person's filter
        const [filter, setFilter] = createSignal<JsonCondition>({}, { ownedWrite: true });
        this.catalog = properties.catalog;
        this.filter = filter;
        this.#properties = properties;
        this.#setFilter = (condition) => void setFilter(condition);

        // read and write the view in the nearest outlet's address
        this.#outlet = useOutlet();

        // follow the view's groups of the objects, and their totals
        this.groups = useQuery(() => source.groups({ view: this.view(), where: this.filtered() }));
        this.totals = useQuery(() => source.totals({ view: this.view(), where: this.filtered() }));

        // count all objects within: the view without its condition, groups or hidden objects
        this.all = useQuery(() => {
            const {
                where: _where,
                groupBy: _groupBy,
                completed: _completed,
                ...view
            } = this.view();

            return source.totals({
                view: { ...view, children: "flat", totals: { count: { function: "count" } } },
                where: properties.within,
            });
        });
    }

    /** Read the name of the view shown: the address's, else the catalog's first. */
    name(): string {
        // take the first view, which every type declares at least one of
        const [location] = this.#outlet;
        const [first] = this.catalog.views();

        return (
            location().query.view ?? present(first, `a view of '${this.catalog.type.name}'`).name
        );
    }

    /** Read the view shown. */
    view(): ObjectView {
        return this.catalog.view(this.name());
    }

    /** Read the condition of the objects within, as the person filters them. */
    filtered(): JsonCondition {
        return { AND: [this.filter(), this.#properties.within] };
    }

    /** Count the objects shown. */
    count(): number {
        return this.groups().reduce((count, group) => count + group.rows.length, 0);
    }

    /** Report whether no object exists within, whatever the view and the person's filter. */
    isNone(): boolean {
        // read the whole view's count, absent when no object was measured
        const totals = this.all().of();

        return totals === undefined || Number(totals["count"]) === 0;
    }

    /** Report whether it shows nothing: no objects, and no empty groups the view keeps. */
    isEmpty(): boolean {
        // count the empty groups a grouped view keeps as shown, such as a board's columns
        const view = this.view();
        const isKept = (view.groupBy ?? []).length > 0 && view.hasEmptyGroups === true;

        return this.count() === 0 && !(isKept && this.groups().length > 0);
    }

    /** List the fields the rows show, without those every object within shares. */
    fields(): readonly string[] {
        return (this.view().fields ?? []).filter(
            (name) => !Object.hasOwn(this.#properties.within, name),
        );
    }

    /** Show the objects by another view, by its name. */
    pick(name: string): void {
        const [, navigate] = this.#outlet;
        navigate({ query: { view: name } });
    }

    /** Replace the person's filter. */
    setFilter(condition: JsonCondition): void {
        this.#setFilter(condition);
    }
}
