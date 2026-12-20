import { Condition, Namespace, Predicate, Table, TABLE } from "@destack/db";
import { ObjectError } from "../error/error.ts";
import type { FamilyError } from "@destack/error";
import { SOURCE_LOCALIZATION } from "@destack/locale";
import { ObjectAppearance, UNTITLED } from "../presentation/appearance.ts";
import { type JsonObject, present, schema } from "@destack/schema";
import { ObjectReference } from "@destack/sync";

import { Step } from "../method/step.ts";
import { Casing } from "../object/name.ts";
import { Carry, type Field, StateMachine } from "../field/field.ts";
import type { MethodCall } from "../method/call.ts";
import type { MethodConfiguration } from "../method/method.ts";
import { defineMethod, Method, type MethodVisibility } from "../method/method.ts";
import {
    type Procedure,
    type ReplayFields,
    type ValueFields,
    type RowSchema,
    type TargetFields,
} from "../method/procedure.ts";
import type { ObjectType } from "../object/object.ts";
import type { RelationGraph } from "../query/query.ts";
import type { TraitBehavior } from "./trait.ts";

/**
 * The most objects one transition carries, refused beyond.
 *
 * Each moved object is an update of about five statements: its read, its permission, its row,
 * its history record and its log entry.
 * At about 0.3 ms a statement inside one Postgres transaction, 500 objects take under a second.
 */
const MAX_CARRY = 500;

/** The input of a carrying transition: the container it moves the objects to, null for none. */
const CARRY_INPUT = schema.object({ carryTo: ObjectReference.nullable() });

/** The keys of an object a transition carries. */
const CARRIED_ROW = schema.looseObject({
    id: schema.string().min(1),
    scope: schema.string().min(1),
});

/** The state fields of an object and the machines they follow, by field name. */
export type StateFields = readonly (readonly [string, StateMachine])[];

/** The transition names of an object's state fields. */
type TransitionName<Fields> = {
    [Property in keyof Fields]: Fields[Property] extends Field<infer Configuration>
        ? Configuration["machine"] extends StateMachine
            ? keyof Configuration["machine"]["transitions"] & string
            : never
        : never;
}[keyof Fields];

/** The transition of an object's state fields under a name. */
type TransitionOf<Fields, Name> = {
    [Property in keyof Fields]: Fields[Property] extends Field<infer Configuration>
        ? Configuration["machine"] extends StateMachine
            ? Name extends keyof Configuration["machine"]["transitions"]
                ? Configuration["machine"]["transitions"][Name]
                : never
            : never
        : never;
}[keyof Fields];

/** The fields a transition writes beside its state. */
type TransitionFields<Transition> = Transition extends {
    readonly fields: readonly (infer Name extends string)[];
}
    ? Name
    : never;

/** The input a transition takes beside its fields: the container it carries to, when it carries. */
type TransitionInput<Transition> = Transition extends { readonly carry: Carry }
    ? typeof CARRY_INPUT
    : never;

/** Who may call a transition, clients too when it declares none. */
type TransitionVisibility<Transition> = Transition extends {
    readonly visibility: infer Visibility extends MethodVisibility;
}
    ? Visibility
    : "client";

/** The methods the transitions of an object's state fields derive. */
export type TransitionMethodMap<Fields> = {
    readonly [Name in TransitionName<Fields>]: Method<{
        kind: "transition";
        permission: string;
        mutates: true;
        fields: TransitionFields<TransitionOf<Fields, Name>>;
        input: TransitionInput<TransitionOf<Fields, Name>>;
        visibility: TransitionVisibility<TransitionOf<Fields, Name>>;
    }>;
};

/** Transitions of state fields. */
export const transitions: TraitBehavior<StateFields> = {
    options: (definition) => {
        // collect the fields following a machine
        const fields = Object.entries(definition.fields ?? {}).flatMap(([name, declared]) =>
            declared.machine === undefined ? [] : [[name, declared.machine] as const],
        );

        return fields.length === 0 ? undefined : fields;
    },
    columns: () => ({}),
    constraints: () => [],
    methods: (fields) => {
        // derive one method per transition
        const methods: Record<string, Method> = {};
        for (const [field, machine] of fields) {
            for (const [name, transition] of Object.entries(machine.transitions)) {
                if (Object.hasOwn(methods, name)) {
                    throw new TypeError(
                        `transition '${name}' is declared by more than one state field`,
                    );
                }
                methods[name] = Transitions.method(field, name, transition);
            }
        }

        return methods;
    },
};

/** The container a carrying transition's call moves the carried objects to, by its input. */
type CarryFields<Declaration extends Method> = [NonNullable<Declaration["input"]>] extends [never]
    ? unknown
    : NonNullable<Declaration["input"]> extends typeof CARRY_INPUT
      ? typeof CARRY_INPUT.shape
      : unknown;

/** The procedures transitions derive, taking the fields a transition records. */
export type TransitionProcedures<Object extends ObjectType, Declaration extends Method = Method> = {
    transition: Procedure<
        schema.Object<
            TargetFields<Object> &
                ReplayFields<Object> &
                ValueFields<Object, NonNullable<Declaration["fields"]>[number] & string> &
                CarryFields<Declaration>
        >,
        RowSchema<Object>
    >;
};

/** The methods changing state fields through their transitions. */
export const Transitions = {
    /** Refuse a state move no transition makes. */
    blocked(
        type: ObjectType,
        row: JsonObject,
        machine: StateMachine,
        move: { readonly from: string; readonly to: string },
        message: string,
    ): FamilyError<"TRANSITION_BLOCKED"> {
        // read the object's title, else untitled
        const title = ObjectAppearance.titled(type, row, SOURCE_LOCALIZATION) ?? UNTITLED;

        // read each state's title, else its name
        const state = (name: string) => machine.states?.[name]?.title ?? name;
        const data = { title, from: state(move.from), to: state(move.to) };

        return ObjectError.of("TRANSITION_BLOCKED", message, { data });
    },

    /** Require a transition moving an object's state field to a state, and its permission. */
    async require(
        context: MethodCall<MethodConfiguration, unknown, string>,
        field: string,
        to: string,
        isPredicted: boolean,
    ): Promise<void> {
        // find the transition from the state the object is in, refusing a move none makes
        const machine = present(context.object.fields[field]?.machine, `state field '${field}'`);
        const target = present(context.target, "the object");
        const from = schema.string().parse(target[field]);

        // move a machine moving freely under the update's permission
        if (machine.moves === "any") {
            return;
        }
        const name = StateMachine.between(machine, from, to);
        if (name === undefined) {
            throw Transitions.blocked(
                context.object,
                context.object.table[TABLE].encode(target),
                machine,
                { from, to },
                `cannot move ${context.object.name} '${field}' from '${from}' to '${to}': missing transition`,
            );
        }

        // require the transition's permission of a call its store decides
        if (!isPredicted) {
            const { permission } = present(machine.transitions[name], `transition '${name}'`);
            await context.require(context.object.permission(permission), context.reference());
        }
    },

    /** Require a transition for each state a call's input changes, and its permission. */
    async requireChanged(
        context: MethodCall<MethodConfiguration, unknown, string>,
        changed: readonly string[],
    ): Promise<void> {
        // take the state fields whose value the input changes
        const input: Readonly<Record<string, unknown>> = context.input;
        const target: Readonly<Record<string, unknown>> = present(context.target, "the object");
        const moved = changed.filter(
            (name) =>
                context.object.fields[name]?.machine !== undefined && input[name] !== target[name],
        );

        // move each only as a transition between the two states does
        for (const name of moved) {
            const to = schema.string().parse(input[name]);
            await Transitions.require(context, name, to, context.isPredicted);
        }
    },

    /** Find the transitions a creation starts its states through, refusing a start none makes. */
    starts(
        context: MethodCall<MethodConfiguration, unknown, string | undefined>,
    ): StateMachine["transitions"][string][] {
        // take each state field the creation starts away from its initial state
        const input: Readonly<Record<string, unknown>> = context.input;
        const started = Object.entries(context.object.fields).flatMap(([field, declared]) => {
            const { machine } = declared;
            const to = input[field];

            return machine === undefined ||
                machine.moves === "any" ||
                to === undefined ||
                to === machine.initial
                ? []
                : [{ field, machine, to: schema.string().parse(to) }];
        });

        // find the transition from the initial state to each, refusing a start none makes
        return started.map(({ field, machine, to }) => {
            const name = StateMachine.between(machine, machine.initial, to);
            if (name === undefined) {
                throw Transitions.blocked(
                    context.object,
                    context.input,
                    machine,
                    { from: machine.initial, to },
                    `cannot create ${context.object.name} with '${field}' '${to}': missing transition from '${machine.initial}'`,
                );
            }

            return present(machine.transitions[name], `transition '${name}'`);
        });
    },

    /** Require the permission of each transition a created object started through. */
    async requireStarts(created: MethodCall<MethodConfiguration, unknown, string>): Promise<void> {
        for (const { permission } of Transitions.starts(created)) {
            await created.require(created.object.permission(permission), created.reference());
        }
    },

    /** Change one state field through one transition. */
    method(field: string, name: string, transition: StateMachine["transitions"][string]): Method {
        return defineMethod<{ kind: "transition"; input: schema.Schema }>({
            kind: "transition",
            permission: transition.permission,
            mutates: true,
            ...(transition.fields === undefined ? {} : { fields: transition.fields }),
            ...(transition.visibility === undefined ? {} : { visibility: transition.visibility }),
            ...(transition.title === undefined ? {} : { title: transition.title }),
            ...(transition.icon === undefined ? {} : { icon: transition.icon }),
            ...(transition.carry === undefined
                ? {}
                : {
                      input: CARRY_INPUT,
                      inputFields: (object: ObjectType) => Carry.fields(object),
                  }),
            transition: { field, from: transition.from, to: transition.to },
            inverse: (step) => {
                // find the transition leading back
                const left = step.before?.[field];
                const back = Object.entries(step.object.methods).find(
                    ([, declared]) =>
                        declared.transition?.field === field &&
                        declared.transition.to === left &&
                        declared.transition.from.includes(transition.to),
                );

                // move a free machine back through an update, which it allows between any states
                const machine = step.object.fields[field]?.machine;
                if (back === undefined && machine?.moves === "any" && typeof left === "string") {
                    const before = present(step.before, `the row before '${name}'`);
                    const restored = Object.fromEntries(
                        (transition.fields ?? []).map((recorded) => {
                            // restore each recorded field, null where it had none
                            if (!Object.hasOwn(before, recorded)) {
                                throw new TypeError(
                                    `row before '${name}' is invalid: field '${recorded}' is missing`,
                                );
                            }

                            return [recorded, before[recorded]];
                        }),
                    );
                    const update = Step.call(step, "update", {
                        ...Step.target(step),
                        ...restored,
                        [field]: left,
                    });

                    return update === undefined ? undefined : [update];
                }

                return back === undefined
                    ? undefined
                    : [Step.record(step, back[0], Step.target(step))];
            },
            target: "object",
            result: "object",
            procedure: (method, schemas) => ({
                route: { method: "POST", path: `/{id}/${Casing.kebab(method)}` },
                input: schemas.target.extend({
                    ...schemas.replay,
                    ...(transition.fields === undefined ? {} : schemas.recorded(transition.fields)),
                    ...(transition.carry === undefined ? {} : CARRY_INPUT.shape),
                }),
                output: schemas.row,
            }),
            handler: (context) => {
                // write the state with the fields the transition records
                const written = Object.fromEntries(
                    (transition.fields ?? []).flatMap((recorded) => {
                        const value = context.input[recorded];

                        return value === undefined ? [] : [[recorded, value]];
                    }),
                );

                return context.update({
                    ...Table.parse(context.object.table, written),
                    [field]: transition.to,
                });
            },
            async execute(context) {
                // refuse transitions from any other state
                const state = schema.string().parse(context.target[field]);
                if (!transition.from.includes(state)) {
                    throw Transitions.blocked(
                        context.object,
                        context.object.table[TABLE].encode(context.target),
                        present(context.object.fields[field]?.machine, `state field '${field}'`),
                        { from: state, to: transition.to },
                        `cannot '${name}' ${context.object.name}: '${field}' is '${state}'`,
                    );
                }

                // write the state, then carry the objects the transition moves
                const row = await Method.handle(this, context);
                if (transition.carry !== undefined) {
                    const { carryTo } = CARRY_INPUT.loose().parse(context.input);
                    await Transitions.carry(context, transition.carry, carryTo);
                }

                return row;
            },
        });
    },

    /** Resolve a carry's moved type and its field referring back, refusing an invalid carry. */
    carried(
        object: ObjectType,
        relations: RelationGraph,
        carry: Carry,
    ): { readonly object: ObjectType; readonly field: string } {
        // require a relation to many objects by one reference back to the type
        const relation = relations.relations.of(object.table)[carry.relation];
        const carried = relations.objects.find((each) => each.table === relation?.table);
        const on = relation?.on;
        const found =
            carried === undefined || on?.kind !== "key" || relation?.cardinality !== "many"
                ? undefined
                : Object.entries(carried.fields).find(
                      ([name, declared]) => declared.key(name) === on.column,
                  );
        if (carried === undefined || found === undefined) {
            throw new TypeError(
                `carry '${carry.relation}' of object '${object.name}' is invalid: names no reference to it`,
            );
        }

        // require the conditions to compare the types' own fields
        const conditions = [
            [carry.where, carried],
            [carry.into, object],
        ] as const;
        for (const [condition, type] of conditions) {
            if (condition !== undefined) {
                Predicate.compile(
                    Condition.resolve(condition, Namespace.fields(type.table)),
                    type.table,
                );
            }
        }

        return { object: carried, field: found[0] };
    },

    /** Move an object's carried objects to another object of its type, out of any for null. */
    async carry(
        context: MethodCall<MethodConfiguration, unknown, string>,
        carry: Carry,
        to: ObjectReference | null,
    ): Promise<void> {
        // read the carried type and the container it moves them to, none for null
        const { object } = context;
        const { object: carried, field } = Transitions.carried(object, context.relations, carry);
        const container = to === null ? null : await Transitions.container(context, carry, to);

        // read the objects it moves, refusing more than one transaction moves
        const where = {
            AND: [
                { [field]: { id: context.id } },
                ...(carry.where === undefined ? [] : [carry.where]),
            ],
        };
        const rows = await context.read(carried).findMany({ where, limit: MAX_CARRY + 1 });
        if (rows.length > MAX_CARRY) {
            throw ObjectError.of(
                "MOVE_INVALID",
                `${object.name} '${context.id}' is invalid: carries more than ${MAX_CARRY} of '${carry.relation}'`,
            );
        }

        // move each through its own update as the caller, which checks and records each
        const calls = rows.map((row) => {
            const { id, scope } = CARRIED_ROW.parse(row);

            return carried.record("update", { id, [field]: container }, scope);
        });
        await context.mutate(context.caller, calls);
    },

    /** Read the container a carry moves to, refusing the object itself and one outside `into`. */
    async container(
        context: MethodCall<MethodConfiguration, unknown, string>,
        carry: Carry,
        to: ObjectReference,
    ): Promise<ObjectReference> {
        // refuse another type
        const { object } = context;
        if (!object.isTypeOf(to)) {
            throw ObjectError.of(
                "MOVE_INVALID",
                `${object.name} '${context.id}' is invalid: carries to a ${to.type}`,
            );
        }

        // refuse the object itself
        const id = object.identifier(to.id);
        if (id === context.id) {
            throw ObjectError.of(
                "MOVE_INVALID",
                `${object.name} '${id}' is invalid: carries to itself`,
            );
        }

        // read the container
        const objects = context.read(object);
        const found = await objects.findFirst({ where: { id } });

        // leave a container this replica lacks to its home in a prediction
        if (found === undefined && context.isPredicted) {
            return object.reference(to.scope, id);
        }
        // refuse a missing container
        else if (found === undefined) {
            throw ObjectError.of("REFERENCE_NOT_FOUND", `${object.name} '${id}' not found`);
        }

        // refuse a container outside the condition the carry asks of it
        const isInto =
            carry.into === undefined ||
            (await objects.findFirst({ where: { AND: [{ id }, carry.into] } })) !== undefined;
        if (!isInto) {
            throw ObjectError.of(
                "MOVE_INVALID",
                `${object.name} '${id}' is invalid: outside where '${carry.relation}' may move`,
            );
        }

        return object.reference(CARRIED_ROW.parse(found).scope, id);
    },
};
