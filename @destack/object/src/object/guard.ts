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

/** The definition a guard reads: its fields, presentation and declared guard. */
type GuardedDefinition = Pick<ObjectDefinition, "name" | "fields" | "presentable" | "guard">;

/** The methods a guard reads, those a type's traits derive included. */
type GuardedMethods = Required<ObjectDefinition>["methods"];

/** How a type's guard and listing decide who reads each field. */
export const ObjectGuard = {
    /** Read a type's guard: declared, else a presentable type's over all but its presentation. */
    of(definition: GuardedDefinition, methods: GuardedMethods): ObjectGuard | undefined {
        const reading = ObjectGuard.reading(methods);

        // take the declared guard
        if (definition.guard !== undefined) {
            return definition.guard;
        }
        // guard a presentable type's stored fields at its read permission, but its presentation
        else if (Presentable.options(definition) !== undefined && reading !== undefined) {
            const except = Presentation.columns(Presentable.of(definition)).filter(
                (name) => definition.fields?.[name]?.type !== "rollup",
            );

            return { read: reading, except };
        }
        // guard none
        else {
            return undefined;
        }
    },

    /** Read the permission reading a field: its own, its guard's unless shown, else listing's. */
    field(
        definition: GuardedDefinition,
        methods: GuardedMethods,
        name: string,
    ): string | undefined {
        // read the field's own read permission, then its type's guard
        const own = definition.fields?.[name]?.access?.read;
        const guard = ObjectGuard.of(definition, methods);

        return (
            own ??
            (guard !== undefined && !guard.except.includes(name)
                ? guard.read
                : ObjectGuard.listing(definition, methods))
        );
    },

    /** Read the permission listing the objects: PRESENT for a presentable type, else `list`'s. */
    listing(definition: GuardedDefinition, methods: GuardedMethods): string | undefined {
        const list = permissionOf(methods, "list");
        const isPresentable = list !== undefined && Presentable.options(definition) !== undefined;

        return isPresentable ? PRESENT : list;
    },

    /** Read the permission reading one object: `get`'s, else `list`'s. */
    reading(methods: GuardedMethods): string | undefined {
        return permissionOf(methods, "get") ?? permissionOf(methods, "list");
    },
};

/** Read the permission of a type's method of a kind, none without one. */
function permissionOf(methods: GuardedMethods, kind: string): string | undefined {
    const listed: readonly (Method | false)[] = Object.values(methods);
    const found = listed.find((declared) => declared !== false && declared.kind === kind);

    return found === undefined || found === false ? undefined : found.permission;
}
