import {
    type Field,
    type ObjectType,
    ObjectView,
    objectView,
    Property,
    property,
    type ViewPatch,
} from "@destack/object";
import type { ObjectMethods } from "@destack/object/client";
import { type Identifier, present, schema } from "@destack/schema";
import { setting } from "@destack/setting/object";
import { ObjectTypeReference } from "@destack/sync";
import { type Accessor, createMemo } from "../solid/reactive.ts";
import { views } from "../setting/view.ts";
import { useView } from "../page/context.ts";
import { useClient, useQuery } from "./query.ts";
import { useSetting } from "./scope.ts";

/** The views a space keeps of a type, declared, saved and arranged, and its properties. */
export class ViewCatalog {
    /** The views in order, a saved one replacing the declared one of its name, each as arranged. */
    readonly views: Accessor<readonly ObjectView[]>;
    /** The fields of the type's properties in the space, archived ones too, for saved views. */
    readonly properties: Accessor<Readonly<Record<string, Field>>>;
    /** The fields of the active properties, which details show and new filters and groups offer. */
    readonly active: Accessor<Readonly<Record<string, Field>>>;
    /** The type's key, which saved views and arrangements refer to it by. */
    readonly #key: string;
    /** How the person arranged each view, by key. */
    readonly #patches: Accessor<Readonly<Record<string, ViewPatch>> | undefined>;
    /** Set the person's values of settings, as their own scope keeps them. */
    readonly #set: ObjectMethods<typeof setting>["set"];
    /** The page's installation, where the person's arrangement of its views applies. */
    readonly #installation: Identifier<"installation">;

    /** Follow a type's views in the view's space, and the person's arrangement of them. */
    constructor(type: ObjectType) {
        // follow the space's saved views of the type
        this.#key = ObjectTypeReference.key(type.typeReference);
        const client = useClient({ objectView, property });
        const saved = useQuery(() =>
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
        this.#patches = useSetting(views);
        const context = useView();
        this.#installation = schema.identifier("installation").parse(context.installation);
        this.#set = useClient({ setting }, { scope: () => context.user.id }).setting.set;

        // list the views as the person sees them
        this.views = createMemo(() => {
            // read the saved views over the declared ones
            const stored = saved().map((row): ObjectView => ({ name: row.name, ...row.view }));
            const listed = type.viewsWith(stored);

            // arrange each as the person did
            const patches = this.#patches() ?? {};

            return listed.map((view) =>
                ObjectView.parse({ ...view, ...patches[this.#keyOf(view.name)] }),
            );
        });
    }

    /** Find a view by its name, refusing one the type lacks. */
    view(name: string): ObjectView {
        return present(
            this.views().find((view) => view.name === name),
            `view '${name}'`,
        );
    }

    /** Change how the person sees a view, keeping their other changes to it. */
    arrange(name: string, patch: ViewPatch): ReturnType<ObjectMethods<typeof setting>["set"]> {
        // set every arrangement again in the page's installation, this view's changed
        const patches = this.#patches() ?? {};
        const key = this.#keyOf(name);
        const changed = { ...patches, [key]: { ...patches[key], ...patch } };

        return this.#set(views.write(changed, { installation: this.#installation }));
    }

    /** Key a view of the type for the person's arrangement. */
    #keyOf(name: string): string {
        return `${this.#key}/${name}`;
    }
}
