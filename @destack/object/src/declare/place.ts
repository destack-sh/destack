import { type JsonValue, present, schema } from "@destack/schema";
import { ObjectReference } from "@destack/sync";
import { ObjectInput, type PlaceValue } from "./variable.ts";

/** The values a part of a page gives to the actions in it, by key. */
export class Place {
    /** Read each value, by key. */
    readonly #values: ReadonlyMap<string, () => JsonValue>;
    /** The keys of the values the person's presence carries to the others on the object. */
    readonly #shared: ReadonlySet<string>;
    /** The keys of the values a new object does not start with. */
    readonly #closed: ReadonlySet<string>;
    /** Whether a new object goes in the current objects, instead of only starting in them. */
    readonly #isFixed: boolean;

    /** Create a place without values, or with those read by key. */
    constructor(
        values: ReadonlyMap<string, () => JsonValue> = new Map(),
        shared: ReadonlySet<string> = new Set(),
        closed: ReadonlySet<string> = new Set(),
        isFixed = false,
    ) {
        // set the values and how a new object starts from them
        this.#values = values;
        this.#shared = shared;
        this.#closed = closed;
        this.#isFixed = isFixed;
    }

    /** Create the place others see of a person, from the values their presence carries. */
    static of(values: Readonly<Record<string, JsonValue>>): Place {
        const map = new Map(Object.entries(values).map(([key, value]) => [key, () => value]));

        return new Place(map, new Set(map.keys()));
    }

    /** Create a place with current objects, the last one of each type. */
    static current(...references: readonly ObjectReference[]): Place {
        const values = references.map(
            (reference) => [ObjectInput.keyOf("current", reference), () => reference] as const,
        );

        return new Place(new Map(values));
    }

    /** Create a place with objects: a single one is current, several are selected. */
    static objects(references: readonly ObjectReference[]): Place {
        return references.length === 1 ? Place.current(...references) : Place.selected(references);
    }

    /** Create a place with selected objects, each with those of its type. */
    static selected(references: readonly ObjectReference[]): Place {
        const byType = Map.groupBy(references, (reference) =>
            ObjectInput.keyOf("selected", reference),
        );

        const values = new Map([...byType].map(([key, objects]) => [key, () => objects]));

        return new Place(values, new Set(byType.keys()));
    }

    /** Give a key too, with a value that may still load. */
    with<const Value>(key: PlaceValue<Value>, value: () => Readonly<Value> & JsonValue): Place {
        // share it too where its key is shared
        const values = new Map([...this.#values, [key.key, value]]);
        const shared = key.isShared ? new Set([...this.#shared, key.key]) : this.#shared;

        return new Place(values, shared, this.#closed, this.#isFixed);
    }

    /** Start no new object in some current objects, such as those in the trash. */
    closing(references: readonly ObjectReference[]): Place {
        const keys = references.map((reference) => ObjectInput.keyOf("current", reference));

        const closed = new Set([...this.#closed, ...keys]);

        return new Place(this.#values, this.#shared, closed, this.#isFixed);
    }

    /** Put each new object in the current objects, such as on the page of a project. */
    fixed(): Place {
        return new Place(this.#values, this.#shared, this.#closed, true);
    }

    /** List the current objects that a new object would go in and that allow none. */
    refusals(): ObjectReference[] {
        const refusing = [...this.#values].filter(
            ([key]) => this.#isFixed && this.#closed.has(key),
        );

        return refusing.map(([, value]) => ObjectReference.parse(value()));
    }

    /** Give only what a new object starts with. */
    starting(): Place {
        // keep the objects a new one goes in
        if (this.#isFixed) {
            return this;
        }
        const open = [...this.#values].filter(([key]) => !this.#closed.has(key));

        return new Place(new Map(open), this.#shared, this.#closed);
    }

    /** Write the values by key, as JSON reads a place. */
    toJSON(): Record<string, JsonValue> {
        return Object.fromEntries([...this.#values].map(([key, value]) => [key, value()]));
    }

    /** Report whether a key has a value here, which may still load. */
    has(key: string): boolean {
        return this.#values.has(key);
    }

    /** Read the value a key has here, absent for none. */
    get(key: string): JsonValue | undefined {
        return this.#values.get(key)?.();
    }

    /** List the current objects at some places, the nearest first. */
    static currents(places: readonly Place[]): ObjectReference[] {
        // take each current object's reference, in the places' order
        return places.flatMap((place) =>
            [...place.#values]
                .filter(([key]) => key.startsWith(ObjectInput.prefixOf("current")))
                .map(([, value]) => ObjectReference.parse(value())),
        );
    }

    /** List the objects selected at some places, the nearest of each type. */
    static selection(places: readonly Place[]): ObjectReference[] {
        // take each type's nearest
        const nearest = new Map<string, JsonValue>();
        for (const place of places.toReversed()) {
            for (const [key, value] of place.#values) {
                if (key.startsWith(ObjectInput.prefixOf("selected"))) {
                    nearest.set(key, value());
                }
            }
        }

        return [...nearest.values()].flatMap((value) => schema.array(ObjectReference).parse(value));
    }

    /** Read the one object of the nearest place with any: its lone selected or current one. */
    static one(places: readonly Place[]): ObjectReference | undefined {
        const given = places
            .map((place) => {
                const selection = Place.selection([place]);

                return selection.length > 0 ? selection : Place.currents([place]).slice(0, 1);
            })
            .find((objects) => objects.length > 0);

        return given?.length === 1 ? given[0] : undefined;
    }

    /** Read the shared values of some places by key, each from the nearest place giving it. */
    static shared(places: readonly Place[]): Record<string, JsonValue> {
        // take each key's nearest value, the farthest place first
        const nearest = new Map<string, JsonValue>();
        for (const place of places.toReversed()) {
            for (const key of place.#shared) {
                nearest.set(key, present(place.get(key), `the value of '${key}'`));
            }
        }

        return Object.fromEntries(nearest);
    }

    /** Read the nearest value some keys have, at the first place with one of them. */
    static nearest(places: readonly Place[], keys: readonly string[]): JsonValue | undefined {
        return places
            .flatMap((place) => keys.map((key) => place.get(key)))
            .find((value) => value !== undefined);
    }
}
