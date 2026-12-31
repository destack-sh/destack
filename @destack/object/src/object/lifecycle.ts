import { Condition, type OpenCondition, Row, Table } from "@destack/db";
import { Duration, JsonValue, present, schema } from "@destack/schema";
import { METHOD_KINDS, type MethodKind } from "../method/kind.ts";
import type { ObjectTraits } from "./object.ts";
import type { ExpiryRule } from "../trait/expiring.ts";
import type { TrashableDefinition } from "../trait/trashable.ts";
import type { TraitPermission } from "../trait/trait.ts";
import type { SuspendableDefinition } from "../trait/suspendable.ts";

/** Where an object is in its lifecycle, the phases in order of precedence. */
export const ObjectPhase = schema.enum([
    "deleting",
    "trashed",
    "expired",
    "suspended",
    "archived",
    "template",
    "live",
]);
/** Where an object is in its lifecycle. */
export type ObjectPhase = schema.Infer<typeof ObjectPhase>;

/** The column marking each phase but expired and live, set while an object is in it. */
const MARKS = {
    deleting: "deletedAt",
    trashed: "deletedAt",
    suspended: "suspendedAt",
    archived: "archivedAt",
    template: "templateId",
} as const;

/** The phases whose objects free their unique keys and numbers. */
const KEYLESS_PHASES = ["deleting", "trashed", "template"] as const;

/** Why an object in a phase refuses a method or a child. */
export const PHASE_REASONS: Readonly<Record<ObjectPhase, string>> = {
    deleting: "being deleted",
    trashed: "in the trash",
    expired: "expired",
    suspended: "suspended",
    archived: "archived",
    template: "a template",
    live: "live",
};

/** The phases whose objects allow new children. */
const PARENT_PHASES: ReadonlySet<ObjectPhase> = new Set(["live", "suspended", "template"]);

/** The phases a list leaves out unless its query selects them. */
const UNLISTED_PHASES: ReadonlySet<ObjectPhase> = new Set(["trashed", "archived", "template"]);

/** The method kinds only one phase allows: restoring and purging the trash, unarchiving. */
const PHASE_KINDS: Readonly<Partial<Record<MethodKind, ObjectPhase>>> = {
    restore: "trashed",
    purge: "trashed",
    unarchive: "archived",
};

/** The method kind that takes an object out of each phase. */
const EXIT_KINDS: Readonly<Partial<Record<ObjectPhase, MethodKind>>> = {
    trashed: "restore",
    archived: "unarchive",
};

/** The method kinds each listed phase allows, the trash's reads and a revert out of it included. */
const PHASE_METHODS: Readonly<Partial<Record<ObjectPhase, ReadonlySet<MethodKind>>>> = {
    trashed: new Set(["get", "restore", "revert", "purge"]),
    archived: new Set(["unarchive", "revert", "delete"]),
    template: new Set(["update", "move", "delete", "edit", "replace", "splice"]),
};

/** The traits that put objects in phases beyond live. */
export type PhaseTraits<Permissions extends string = string> = Pick<
    ObjectTraits<Permissions>,
    "trashable" | "archivable" | "expiring" | "suspendable" | "templated"
>;

/** How a type's objects are deleted, archived, expired, suspended and templated. */
export class ObjectLifecycle<Permissions extends string = string> {
    /** How deleted objects stay restorable, for trashable objects. */
    readonly trashable: TrashableDefinition<Permissions> | undefined;
    /** Who archives the objects, for archivable objects. */
    readonly archivable: TraitPermission<Permissions> | undefined;
    /** When their store removes the objects, for expiring objects. */
    readonly expiring: readonly ExpiryRule[] | undefined;
    /** The conditions that release deleted controlled objects before they go. */
    readonly finalizers: readonly string[];
    /** Who suspends the objects, for suspendable objects. */
    readonly suspendable: SuspendableDefinition<Permissions> | undefined;
    /** Who saves the objects as templates, for templated objects. */
    readonly templated: TraitPermission<Permissions> | undefined;
    /** Read the type's table, which the expiry rules' conditions compare. */
    readonly #table: () => Table;
    /** The compiled condition of each expiry rule that has one. */
    readonly #matchers = new Map<ExpiryRule, ReturnType<typeof Condition.matcher>>();

    /** Read a type's lifecycle from its traits, its controller's finalizers and its table. */
    constructor(
        traits: PhaseTraits<Permissions>,
        finalizers: readonly string[],
        table: () => Table,
    ) {
        // read the phase traits and the finalizers
        this.trashable = traits.trashable;
        this.archivable = traits.archivable;
        this.expiring = traits.expiring;
        this.finalizers = finalizers;
        this.suspendable = traits.suspendable;
        this.templated = traits.templated;
        this.#table = table;
    }

    /** The phases the type's traits allow, in order of precedence. */
    get phases(): readonly ObjectPhase[] {
        const allows: Readonly<Record<ObjectPhase, boolean>> = {
            deleting: this.trashable === undefined && this.finalizers.length > 0,
            trashed: this.trashable !== undefined,
            expired: this.expiring !== undefined,
            suspended: this.suspendable !== undefined,
            archived: this.archivable !== undefined,
            template: this.templated !== undefined,
            live: true,
        };

        return ObjectPhase.options.filter((phase) => allows[phase]);
    }

    /** Select a read's rows in every phase, as a read by identifier does. */
    get everyPhase(): {
        readonly deleted?: "include";
        readonly archived?: "include";
        readonly templates?: "include";
    } {
        return {
            ...(this.trashable === undefined ? {} : { deleted: "include" }),
            ...(this.archivable === undefined ? {} : { archived: "include" }),
            ...(this.templated === undefined ? {} : { templates: "include" }),
        };
    }

    /** List the columns marking the type's phases, such as `deletedAt` in a trash. */
    get marks(): readonly string[] {
        return [...new Set(this.phases.filter(hasMark).map((phase) => MARKS[phase]))];
    }

    /** Report whether deleting an object waits for its trash or its finalizers. */
    get defers(): boolean {
        return this.phases.includes("deleting") || this.phases.includes("trashed");
    }

    /** The condition of the rows that unique keys and numbers cover. */
    get unique(): OpenCondition {
        const keyless = KEYLESS_PHASES.filter((phase) => this.phases.includes(phase));

        return Object.fromEntries(keyless.map((phase) => [MARKS[phase], { isNull: true }]));
    }

    /** List the method kinds that take an object out of a phase, such as restore and purge. */
    exits(phase: ObjectPhase): readonly MethodKind[] {
        return METHOD_KINDS.filter((kind) => PHASE_KINDS[kind] === phase);
    }

    /** Read the method kind that takes an object out of a phase, if any. */
    exit(phase: ObjectPhase): MethodKind | undefined {
        return EXIT_KINDS[phase];
    }

    /** Report whether an object refuses changes to its fields and text in its phase at a time. */
    isLocked(row: Readonly<Record<string, unknown>>, at: number): boolean {
        return !this.allows({ kind: "update", mutates: true }, this.phase(row, at));
    }

    /** Report whether a row is a template, whatever other phase it is in. */
    isTemplate(row: Readonly<Record<string, unknown>>): boolean {
        const mark = row[MARKS.template];

        return this.phases.includes("template") && mark !== undefined && mark !== null;
    }

    /** Report whether a deleted row waits for its finalizers. */
    isDeleting(row: Readonly<Record<string, unknown>>): boolean {
        const mark = row[MARKS.deleting];

        return this.phases.includes("deleting") && mark !== undefined && mark !== null;
    }

    /** Read the phase of a row, with the fields its expiry rules compare: the first it is in. */
    phase(row: Readonly<Record<string, unknown>>, now: number): ObjectPhase {
        const found = this.phases.find((phase) => this.#is(phase, row, now));

        return present(found, "the live phase");
    }

    /** Build the condition of the rows in the phases, by the marks of those asked or left out. */
    where(phases: readonly ObjectPhase[]): OpenCondition {
        // take the rows of the asked phases alone when live is left out
        const own = this.phases.filter(hasMark);
        if (!phases.includes("live")) {
            const conditions = own
                .filter((phase) => phases.includes(phase))
                .map((phase) => ({ [MARKS[phase]]: { isNotNull: true } }));
            const [only] = conditions;

            return conditions.length === 1 && only !== undefined ? only : { OR: conditions };
        }

        // leave out the rows of each phase left out
        const left = own.filter((phase) => !phases.includes(phase));

        return Object.fromEntries(left.map((phase) => [MARKS[phase], { isNull: true }]));
    }

    /** Match the rows a list shows: none in the trash or the archive, and no template. */
    get listed(): OpenCondition {
        return this.where(this.phases.filter((phase) => !UNLISTED_PHASES.has(phase)));
    }

    /** Report whether an object in a phase allows new children. */
    allowsChild(phase: ObjectPhase): boolean {
        return PARENT_PHASES.has(phase);
    }

    /** Report whether an object in a phase allows a method from outside its package. */
    allows(
        method: { readonly kind: MethodKind; readonly mutates: boolean },
        phase: ObjectPhase,
    ): boolean {
        // allow nothing once expired, and in the trash only its listed kinds
        const listed = PHASE_METHODS[phase];
        const only = PHASE_KINDS[method.kind];
        if (phase === "expired") {
            return false;
        } else if (phase === "trashed") {
            return listed?.has(method.kind) === true;
        }
        // allow every read in the other phases
        else if (!method.mutates) {
            return true;
        }
        // allow every kind but deleting again while deleting
        else if (phase === "deleting") {
            return method.kind !== "delete" && only === undefined;
        }
        // allow a phase's listed kinds
        else if (listed !== undefined) {
            return listed.has(method.kind);
        }
        // allow every kind but those of other phases
        else {
            return only === undefined || only === phase;
        }
    }

    /** Report whether a row is in a phase at a time. */
    #is(phase: ObjectPhase, row: Readonly<Record<string, unknown>>, now: number): boolean {
        // expire by any rule that applies and whose window passed
        if (phase === "expired") {
            return (this.expiring ?? []).some((rule) => {
                const from = row[rule.from];
                const isPast =
                    typeof from === "number" && from <= now - Duration.milliseconds(rule.after);

                return isPast && this.#applies(rule, row);
            });
        }
        // take live always, as the last phase
        else if (phase === "live") {
            return true;
        }
        // mark every other phase by its column
        else {
            const mark = row[MARKS[phase]];

            return mark !== undefined && mark !== null;
        }
    }

    /** Report whether an expiry rule applies to a row, by its condition. */
    #applies(rule: ExpiryRule, row: Readonly<Record<string, unknown>>): boolean {
        // apply a rule without a condition to every row
        if (rule.where === undefined) {
            return true;
        }

        // compile the condition once
        const table = this.#table();
        const matches =
            this.#matchers.get(rule) ?? Condition.matcher(rule.where, table, refuseVariable);
        this.#matchers.set(rule, matches);

        return matches(JsonValue.object(Table.record(table, Row.parse(row))));
    }
}

/** Refuse a variable in an expiry rule's condition, which reads only its object. */
function refuseVariable(variable: string): never {
    throw new TypeError(
        `variable '${variable}' is invalid: an expiry rule's condition reads only its object`,
    );
}

/** Report whether a column marks a phase. */
function hasMark(phase: ObjectPhase): phase is keyof typeof MARKS {
    return Object.hasOwn(MARKS, phase);
}
