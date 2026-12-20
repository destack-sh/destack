import { PRESENT } from "@destack/access";
import { Presentable, Presentation } from "../trait/presentable.ts";
import type { Method } from "../method/method.ts";
import type { ObjectDefinition } from "./object.ts";

/** The permission a type's fields need to be read, but those it shows to everyone listing them. */
export interface ObjectGuard<Granted extends string = string> {
    /** The permission a caller reads the guarded fields with. */
    readonly read: Granted;
    /** The fields shown without it, beside the identifier and the scope. */
    readonly except: readonly string[];
}

/** The definition a guard reads: its fields, presentation, methods and declared guard. */
type GuardedDefinition = Pick<
    ObjectDefinition,
    "name" | "fields" | "presentable" | "methods" | "guard"
>;

/** How a type's guard and listing decide who reads each field. */
export const ObjectGuard = {
    /** Read a type's guard: declared, else a presentable type's over all but its presentation. */
    of(definition: GuardedDefinition): ObjectGuard | undefined {
        const reading = ObjectGuard.reading(definition);

        // take the declared guard
        if (definition.guard !== undefined) {
            return definition.guard;
        }
        // guard a presentable type's fields at its read permission, but its presentation
        else if (Presentable.options(definition) !== undefined && reading !== undefined) {
            return { read: reading, except: Presentation.columns(Presentable.of(definition)) };
        }
        // guard none
        else {
            return undefined;
        }
    },

    /** Read the permission reading a field: its own, its guard's unless shown, else listing's. */
    field(definition: GuardedDefinition, name: string): string | undefined {
        // read the field's own read permission, then its type's guard
        const own = definition.fields?.[name]?.access?.read;
        const guard = ObjectGuard.of(definition);

        return (
            own ??
            (guard !== undefined && !guard.except.includes(name)
                ? guard.read
                : ObjectGuard.listing(definition))
        );
    },

    /** Read the permission listing the objects: PRESENT for a presentable type, else `list`'s. */
    listing(definition: GuardedDefinition): string | undefined {
        const list = permissionOf(definition, "list");
        const isPresentable = list !== undefined && Presentable.options(definition) !== undefined;

        return isPresentable ? PRESENT : list;
    },

    /** Read the permission reading one object: `get`'s, else `list`'s. */
    reading(definition: GuardedDefinition): string | undefined {
        return permissionOf(definition, "get") ?? permissionOf(definition, "list");
    },
};

/** Read the permission of a type's method of a kind, none without one. */
function permissionOf(definition: GuardedDefinition, kind: string): string | undefined {
    const methods: readonly (Method | false)[] = Object.values(definition.methods ?? {});
    const found = methods.find((declared) => declared !== false && declared.kind === kind);

    return found === undefined || found === false ? undefined : found.permission;
}
