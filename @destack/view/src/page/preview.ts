import type { ObjectType } from "@destack/object";
import { type JsonObject, JsonValue } from "@destack/schema";
import type { ObjectReference } from "@destack/sync";
import { createContext } from "../solid/context.ts";
import { type Accessor, createSignal, type Setter } from "../solid/reactive.ts";

/** The object whose stored preview the content is captured for, null outside a capture. */
export const PreviewCaptureContext = createContext<ObjectReference | null>(null);

/** Field values shown over some objects of a type. */
interface FieldPreview {
    /** The type. */
    readonly object: ObjectType;
    /** The identifiers of the objects. */
    readonly ids: ReadonlySet<string>;
    /** The values by field. */
    readonly values: JsonObject;
}

/** The field values queries show over the stored ones. */
export class ObjectPreview {
    /** The previews, the latest last. */
    readonly #shown: Accessor<readonly FieldPreview[]>;
    /** Replace the previews. */
    readonly #setShown: Setter<readonly FieldPreview[]>;

    /** Start without previews. */
    constructor() {
        const [shown, setShown] = createSignal<readonly FieldPreview[]>([], { ownedWrite: true });
        this.#shown = shown;
        this.#setShown = setShown;
    }

    /** Show field values over some objects of a type until the returned stop. */
    show(object: ObjectType, ids: readonly string[], values: JsonObject): () => void {
        const preview: FieldPreview = { object, ids: new Set(ids), values };
        this.#setShown((shown) => [...shown, preview]);

        return () => void this.#setShown((shown) => shown.filter((each) => each !== preview));
    }

    /** Lay the previewed values of a type over the rows of its query, the same rows without one. */
    over(object: ObjectType, read: unknown): unknown {
        // return rows without a preview
        const shown = this.#shown().filter((each) => each.object.same(object));
        if (shown.length === 0) {
            return read;
        }

        // lay the previews over each row
        const rows: readonly unknown[] = Array.isArray(read) ? read : [read];
        const laid = rows.map((row) => ObjectPreview.#lay(shown, row));
        if (laid.every((row, place) => row === rows[place])) {
            return read;
        }

        return Array.isArray(read) ? laid : laid[0];
    }

    /** Lay previews over a row, the same row where no value differs. */
    static #lay(shown: readonly FieldPreview[], row: unknown): unknown {
        // find the previews of the object
        if (typeof row !== "object" || row === null || !("id" in row)) {
            return row;
        }
        const { id } = row;
        const own = shown.filter(({ ids }) => typeof id === "string" && ids.has(id));

        // merge each value into its field
        const stored = new Map(Object.entries(row));
        const laid = new Map(stored);
        for (const { object, values } of own) {
            for (const [name, value] of JsonValue.entries(values)) {
                const field = object.fields[name];
                if (field !== undefined && laid.has(name)) {
                    laid.set(name, field.merge(laid.get(name) ?? null, value));
                }
            }
        }
        const isSame = [...laid].every(([name, value]) =>
            JsonValue.equals(value, stored.get(name)),
        );

        return isSame ? row : Object.fromEntries(laid);
    }
}
