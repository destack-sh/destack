import { type Row, TABLE } from "@destack/db";
import { type JsonObject, JsonValue, present, schema, Version } from "@destack/schema";
import { ObjectTypeReference } from "@destack/sync";
import type * as sync from "@destack/sync";
import type { ObjectType } from "../object/object.ts";
import { StateMachine } from "../field/field.ts";
import type { MethodKind } from "./method.ts";

/** The identifiers of the objects a bulk creation created, in item order. */
export const BatchIds = schema.object({ ids: schema.array(schema.string()) });

/** The schema of a stored step, for worker channels and request logs. */
const STORED_STEP_SCHEMA = schema.looseObject({
    object: ObjectTypeReference,
    release: Version,
    name: schema.string(),
    input: schema.jsonObject(),
    result: schema.json().exactOptional(),
    before: schema.jsonObject().exactOptional(),
    after: schema.jsonObject().exactOptional(),
});

/** A call that happened, with the target's rows before, after and now in their JSON form. */
export interface Step {
    /** The object type the call acted on. */
    readonly object: ObjectType;
    /** The method's name. */
    readonly name: string;
    /** The call's input, its routing fields included. */
    readonly input: JsonObject;
    /** What the call returned. */
    readonly result?: unknown;
    /** The object's record before the call, each field by its name. */
    readonly before?: JsonObject;
    /** The object's record after the call, each field by its name. */
    readonly after?: JsonObject;
    /** The object's record as the client has it now, each field by its name. */
    readonly current?: JsonObject;
    /** The request that made the call, absent before an undo. */
    readonly request?: string;
}

/** The operations inverses and compositions use on steps. */
export const Step = {
    /** Read the object a step changed, else the first one a bulk creation made. */
    id(step: Step): string | undefined {
        // read the changed object's identifier, else the batch's first
        const batch = BatchIds.safeParse(step.result);
        const first = batch.success ? batch.data.ids[0] : undefined;
        const id = step.after?.["id"] ?? step.before?.["id"] ?? step.input["id"] ?? first;

        return typeof id === "string" ? id : undefined;
    },

    /** Compose two steps on one object into one, keeping the first row before and revision. */
    compose(previous: Step, next: Step): Step | undefined {
        // compose only steps on the same object
        if (!Step.same(Step.target(previous), Step.target(next))) {
            return undefined;
        }

        // take every field either input sets, the first revision, and the first row before
        const { before: _replaced, ...composed } = next;
        const { revision: _predicted, ...later } = next.input;

        return {
            ...composed,
            input: { ...previous.input, ...later },
            ...(previous.before === undefined ? {} : { before: previous.before }),
        };
    },

    /** Record a call to the step object's method of a kind. */
    call(step: Step, kind: MethodKind, input: JsonObject): sync.Call | undefined {
        const found = Object.entries(step.object.methods).find(
            ([, declared]) => declared.kind === kind,
        );

        return found === undefined ? undefined : Step.record(step, found[0], input);
    },

    /** Record a call to a named method of the step's object. */
    record(step: Step, name: string, input: JsonObject): sync.Call {
        return step.object.call(name, input);
    },

    /** Read the scope and the key the step's method found its object by, from its input. */
    keyed(step: Step): JsonObject {
        // read the scope of the call
        const { field: scoped } = step.object.route;
        const scope = scoped === undefined ? undefined : step.input[scoped];
        const placed = scoped === undefined || scope === undefined ? {} : { [scoped]: scope };

        // read the fields of the key
        const key = present(step.object.method(step.name).key, `the key of '${step.name}'`);
        const fields = key.map((field): [string, JsonValue] => [
            field,
            present(step.input[field], field),
        ]);

        return { ...placed, ...Object.fromEntries(fields) };
    },

    /** Build the input identifying the step's object: the object it created, else its target. */
    target(step: Step): JsonObject {
        // read the object's identifier, from its row where a unique key found it
        const id = step.after?.["id"] ?? step.before?.["id"] ?? step.input["id"];
        if (id === undefined) {
            throw new TypeError(`'${step.object.name}.${step.name}' has no object`);
        }

        return Step.reference(step, id);
    },

    /** Build the input identifying one object of the step's type in the scope of the call. */
    reference(step: Step, id: JsonValue): JsonObject {
        // read the scope of the call
        const { field } = step.object.route;
        const scope = field === undefined ? undefined : step.input[field];
        if (field !== undefined && scope === undefined) {
            throw new TypeError(`'${step.object.name}.${step.name}' has no scope`);
        }

        return field === undefined || scope === undefined ? { id } : { [field]: scope, id };
    },

    /** Decide whether two field values have the same JSON form. */
    same(left: JsonValue | undefined, right: JsonValue | undefined): boolean {
        return JsonValue.equals(left ?? null, right ?? null);
    },

    /** Invert a step at a time, against its object's row then, through its method's inverse. */
    inverse(step: Step, current: JsonObject | undefined, now: number): readonly sync.Call[] {
        const method = step.object.method(step.name);

        return method.inverse?.(current === undefined ? step : { ...step, current }, now) ?? [];
    },

    /** Decide whether restoring a step moves each state it changed back as its machine allows. */
    isReversible(step: Step, names: readonly string[]): boolean {
        return names.every((name) => {
            // pass a field that is no state, or a state the step left as it was
            const machine = step.object.fields[name]?.machine;
            const [from, to] = [step.after?.[name], step.before?.[name]];
            if (machine === undefined || Step.same(from, to)) {
                return true;
            }

            return (
                typeof from === "string" &&
                typeof to === "string" &&
                StateMachine.allows(machine, from, to)
            );
        });
    },
};

/** A stored step with its object type, all of it JSON. */
export type StoredStep = Omit<Step, "object" | "current" | "request" | "result"> & {
    /** The result as the server answers it, absent for none. */
    readonly result?: JsonValue;
    /** The package-qualified object type. */
    readonly object: ObjectTypeReference;
    /** The release of the object type's package the step was taken at. */
    readonly release: Version;
};

/** The verbs of stored steps. */
export const StoredStep = {
    /** The schema of a stored step. */
    schema: STORED_STEP_SCHEMA,

    /** Store a call's step with its rows as JSON records. */
    of(
        object: ObjectType,
        name: string,
        input: JsonObject,
        rows: { readonly before: Row | undefined; readonly after: Row | undefined },
        result: unknown,
    ): StoredStep {
        // answer an object method with its row after
        // TODO #Performance: keep only the fields a call changed and its identity, as inverses read the rest from current
        const table = object.table[TABLE];
        const after = rows.after === undefined ? undefined : table.encodeRecord(rows.after);
        const isRow = object.method(name).result === "object" && result !== undefined;
        const answered = isRow ? after : result === undefined ? undefined : JsonValue.of(result);

        return {
            object: object.typeReference,
            release: object.package.version,
            name,
            input,
            ...(answered === undefined ? {} : { result: answered }),
            ...(rows.before === undefined ? {} : { before: table.encodeRecord(rows.before) }),
            ...(after === undefined ? {} : { after }),
        };
    },

    /** Store a call that undo does not take back, by its method and object. */
    call(object: ObjectType, name: string, id: string | undefined): StoredStep {
        return {
            object: object.typeReference,
            release: object.package.version,
            name,
            input: id === undefined ? {} : { id },
        };
    },

    /** Resolve a stored step to its object type, absent once the type changed release. */
    resolve(stored: StoredStep, object: ObjectType): Step | undefined {
        return stored.release === object.package.version ? { ...stored, object } : undefined;
    },
};
