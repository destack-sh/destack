import {
    type Field,
    type ObjectType,
    ObjectView,
    ObjectViewArrangement,
    objectView,
    Property,
    property,
} from "@destack/object";
import type { FindResult } from "@destack/object";
import { type ObjectClient, Submission } from "@destack/object/client";
import { type Identifier, present, schema } from "@destack/schema";
import { ObjectTypeReference } from "@destack/sync";
import { type Accessor, createMemo } from "../solid/reactive.ts";
import { objectViews } from "../setting/view.ts";
import { useView } from "../page/context.ts";
import { useClient, useQuery } from "./query.ts";
import { type SettingState, useSetting } from "./scope.ts";

/** A view the space saved, as its queries find it. */
type ObjectViewRow = FindResult<typeof objectView, typeof objectView>;

/** The views a space keeps of a type, declared, saved and arranged, and its properties. */
export class ObjectViewCatalog {
    /** The views in order, a saved one replacing the declared one of its name, each as arranged. */
    readonly views: Accessor<readonly ObjectView[]>;
    /** The fields of the type's properties in the space, archived ones too, for saved views. */
    readonly properties: Accessor<Readonly<Record<string, Field>>>;
    /** The fields of the active properties, which details show and new filters and groups offer. */
    readonly active: Accessor<Readonly<Record<string, Field>>>;
    /** The type's key, which saved views and arrangements refer to it by. */
    readonly #key: string;
    /** How the person arranges each view, by key. */
    readonly #arrangements: Accessor<Readonly<Record<string, ObjectViewArrangement>> | undefined>;
    /** Set the person's values of settings, as their own scope keeps them. */
    readonly #set: SettingState<typeof objectViews.definition.schema>[1];
    /** The page's installation, where the person's arrangement of its views applies. */
    readonly #installation: Accessor<Identifier<"installation">>;
    /** The type whose views it keeps. */
    readonly #type: ObjectType;
    /** The space's saved views of the type. */
    readonly #saved: Accessor<readonly ObjectViewRow[]>;
    /** Save the space's views. */
    readonly #client: ObjectClient<{ readonly objectView: typeof objectView }>;

    /** Follow a type's views in the view's space, and the person's arrangement of them. */
    constructor(type: ObjectType) {
        // follow the space's saved views of the type
        this.#type = type;
        this.#key = ObjectTypeReference.key(type.typeReference);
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
            // read the saved views over the declared ones
            const stored = this.#saved().map((row): ObjectView => ({
                name: row.name,
                ...row.view,
            }));
            const listed = type.viewsWith(stored);

            // arrange each as the person did, else as it is
            const arrangements = this.#arrangements() ?? {};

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
        return (this.#arrangements() ?? {})[this.#keyOf(name)] !== undefined;
    }

    /** Arrange a view as the person changed it, for them alone, in the page's installation. */
    arrange(view: ObjectView): Submission<unknown> {
        // set every arrangement again in the page's installation, this view's replaced whole
        const arrangements = this.#arrangements() ?? {};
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
            Object.entries(this.#arrangements() ?? {}).filter(([each]) => each !== key),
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
                ? this.#client.objectView.create({ of: this.#type.typeReference, name: kept, view })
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

        return this.#client.objectView.create({ of: this.#type.typeReference, name, view: stored });
    }

    /** Key a view of the type for the person's arrangement. */
    #keyOf(name: string): string {
        return `${this.#key}/${name}`;
    }
}
