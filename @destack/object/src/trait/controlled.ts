import { check, integer, json, type Row, Table, TABLE, text, type Check } from "@destack/db";
import { Plan } from "@destack/resource";
import { Digest, schema } from "@destack/schema";
import { type Environment, STATE_ATTRIBUTE } from "@destack/environment";
import { Message } from "@destack/locale";
import { Trashable } from "./trashable.ts";
import { derivePermissions, type TraitBehavior, callableTrait } from "./trait.ts";
import { ObjectError } from "../error/error.ts";
import { MethodBuilder } from "../method/builder.ts";
import { AWAITING_APPROVAL, Condition, Report, type Status } from "../object/status.ts";
import type { ObjectType } from "../object/object.ts";
import type { TraitTable } from "../object/table.ts";

/** The conditions of a controlled record, by name. */
const CONDITIONS = schema.record(schema.string(), Condition);

/** A condition of a type: its controller, its title and the text of its reasons. */
export const ConditionDeclaration = schema.object({
    /** The controller deciding it. */
    controller: schema.string().min(1),
    /** The title, such as Setup. */
    title: Message,
    /** The text of each reason a person may read, by reason. */
    reasons: schema.record(schema.string().min(1), Message).exactOptional(),
    /** The field with the time since when it has a reason, by reason. */
    times: schema.record(schema.string().min(1), schema.string().min(1)).exactOptional(),
});
/** A condition of a type. */
export type ConditionDeclaration = schema.Infer<typeof ConditionDeclaration>;

/** The method declarations of controlled objects. */
const controlledMethod = new MethodBuilder<TraitTable<{ readonly controlled: true }>>();

/** The method declarations of controlled objects whose risky plans wait for approval. */
const approvalMethod = new MethodBuilder<
    TraitTable<{ readonly controlled: { readonly approval: true } }>
>();

/** How a controller reconciles records, as a type's trait options carry it. */
const controlledDefinition = schema.union([
    schema.literal(true),
    schema.object({
        /** The conditions decided at each generation, by name. */
        conditions: schema.record(schema.string().min(1), ConditionDeclaration).exactOptional(),
        /** The deciding controllers that release a deleted record before it goes. */
        finalizers: schema.array(schema.string().min(1)).exactOptional(),
        /** The reasons of waiting decisions that only a person ends. */
        stalls: schema.array(schema.string().min(1)).exactOptional(),
        /** Whether plans at the space's approval risk wait for an approver. */
        approval: schema.literal(true).exactOptional(),
    }),
]);

/** A controlled type's conditions, its finalizers and its stalls. */
export interface ControlledDeclaration {
    /** The conditions decided at each generation, by name. */
    readonly conditions: Readonly<Record<string, ConditionDeclaration>>;
    /** The controllers that release a deleted record before it goes. */
    readonly finalizers: readonly string[];
    /** The reasons of waiting decisions that only a person ends, approval among them. */
    readonly stalls: readonly string[];
}

/** How controllers reconcile records: their conditions and finalizers, and whether plans wait. */
export type ControlledDefinition =
    | true
    | {
          /** The conditions decided at each generation, by name. */
          readonly conditions?: Readonly<Record<string, ConditionDeclaration>>;
          /** The deciding controllers that release a deleted record before it goes. */
          readonly finalizers?: readonly string[];
          /** The reasons of waiting decisions that only a person ends. */
          readonly stalls?: readonly string[];
          /** Whether plans that lose content or grant access wait for an approver. */
          readonly approval?: true;
      };

/** The methods a controlled object's controller calls. */
export type ControlledMethodMap<Controlled> = Controlled extends { readonly approval: true }
    ? {
          readonly observe: typeof Controlled.observe;
          readonly finalize: typeof Controlled.finalize;
          readonly approvePlan: typeof Controlled.approvePlan;
      }
    : Controlled extends ControlledDefinition
      ? {
            readonly observe: typeof Controlled.observe;
            readonly finalize: typeof Controlled.finalize;
        }
      : {};

/** Records a controller reconciles. */
const controlledTrait: TraitBehavior<ControlledDefinition> = {
    key: "controlled",
    storages: ["durable", "local"],
    options: (definition) => definition.controlled,
    fields: () => Trashable.fields,
    columns: (options) => ({
        ...Controlled.columns(),
        ...Trashable.columns(),
        ...(Controlled.isApproving(options) ? Controlled.approvalColumns() : {}),
    }),
    constraints: (_options, table) => Controlled.checks(table),
    // let an object representing a principal control itself, and only roles approve its plans
    policy: (options, object, permissions) =>
        derivePermissions(
            permissions,
            ["control", ...(Controlled.isApproving(options) ? ["approve"] : [])],
            object.isPrincipal ? ["control"] : [],
        ),
    methods: (options) => ({
        observe: Controlled.observe,
        finalize: Controlled.finalize,
        ...(Controlled.isApproving(options) ? { approvePlan: Controlled.approvePlan } : {}),
    }),
    validate: (_options, object) => Controlled.requireTimes(object),
};

/** Reconcile records with a controller. */
export const controlled = callableTrait("controlled", controlledTrait, true);

/** Build the status update for a condition's report on a controlled target. */
function observeChanges(
    context: {
        readonly object: {
            readonly name: string;
            readonly table: Table;
            readonly package: { readonly name: string; readonly version: string };
            readonly controlled: Pick<ControlledDeclaration, "conditions">;
        };
        readonly environment: Environment;
    },
    target: {
        readonly id: string;
        readonly scope: string;
        readonly generation: number;
        readonly conditions: Readonly<Record<string, Condition>>;
    },
    input: {
        readonly observedGeneration: number;
        readonly condition: string;
        readonly decision?: Report["decision"] | undefined;
        readonly fields?: Readonly<Record<string, unknown>> | undefined;
    },
): Row {
    // decide the condition unless it is older, keeping when it last changed
    const { observedGeneration, condition, decision } = input;
    const { object } = context;
    const previous = target.conditions[condition];
    const now = context.environment.clock.now();
    const isNewer =
        decision !== undefined && observedGeneration >= (previous?.observedGeneration ?? 0);
    const next = isNewer ? Condition.of(previous, decision, observedGeneration, now) : undefined;

    // derive the time of each reason that has a field
    const { times = {} } = object.controlled.conditions[condition] ?? {};
    const derived: Readonly<Record<string, unknown>> =
        next === undefined
            ? {}
            : Object.fromEntries(
                  Object.entries(times).map(([reason, name]) => [
                      name,
                      next.reason === reason ? next.changedAt : null,
                  ]),
              );
    const fields: Readonly<Record<string, unknown>> = { ...input.fields, ...derived };

    // refuse an observation of a generation the record has not arrived at
    const known = new Set(object.table[TABLE].fields);
    const unknown = Object.keys(fields).find((name) => !known.has(name));
    if (observedGeneration > target.generation) {
        throw ObjectError.of(
            "GENERATION_CONFLICT",
            `cannot reconcile ${object.name} at generation '${observedGeneration}': at '${target.generation}'`,
        );
    }
    // refuse a field the object lacks, which writing would drop
    else if (unknown !== undefined) {
        throw ObjectError.of(
            "OBSERVATION_INVALID",
            `field '${unknown}' is invalid: must be a field of ${object.name}`,
        );
    }

    // replace the condition
    const conditions =
        next === undefined ? target.conditions : { ...target.conditions, [condition]: next };

    // log the observation in the observing span
    const { name, version } = object.package;
    const { telemetry } = context.environment;
    telemetry.loggers.getLogger(name, version).emit({
        eventName: "destack.status.observed",
        timestamp: now,
        context: telemetry.context.active(),
        attributes: {
            [STATE_ATTRIBUTE]: `${object.name} ${target.scope}/${target.id}`,
            "destack.status.generation": observedGeneration,
            "destack.status.condition": condition,
            "destack.status.status": decision?.status ?? "",
            "destack.status.reason": decision?.reason ?? "",
            "destack.status.message": decision?.message ?? "",
            "destack.status.fields": Object.keys(fields).join(","),
        },
    });

    return {
        ...Table.parse(object.table, schema.jsonObject().parse(fields)),
        conditions,
    };
}

/** The columns, checks and methods of records a controller reconciles. */
export const Controlled = {
    /** Declare the desired generation, the conditions and the finalizers' releases. */
    columns: controlledColumns,

    /** Read a controlled record's status through the columns, null where hidden. */
    status(row: Row): Status | null {
        const { generation, conditions } = row;
        if (generation === null && conditions === null) {
            return null;
        }

        return {
            generation: schema.number().int().parse(generation),
            conditions: CONDITIONS.parse(conditions),
        };
    },

    /** Declare the waiting plan and the accepted plan digest. */
    approvalColumns: approvalColumns,

    /** Report whether a definition's risky plans wait for approval. */
    isApproving(definition: ControlledDefinition): boolean {
        return definition !== true && definition.approval === true;
    },

    /** Read a type's declared conditions, its finalizers and its stalls. */
    declared(options: unknown): ControlledDeclaration {
        // read the declaration, none for a bare trait
        const definition = controlledDefinition.parse(options);
        if (definition === true) {
            return { conditions: {}, finalizers: [], stalls: [AWAITING_APPROVAL] };
        }

        // refuse a finalizer that decides no condition
        const conditions = definition.conditions ?? {};
        const finalizers = definition.finalizers ?? [];
        const deciders = new Set(Object.values(conditions).map(({ controller }) => controller));
        const stranger = finalizers.find((finalizer) => !deciders.has(finalizer));
        if (stranger !== undefined) {
            throw new TypeError(`finalizer '${stranger}' must decide one of the conditions`);
        }

        return {
            conditions,
            finalizers,
            stalls: [...new Set([AWAITING_APPROVAL, ...(definition.stalls ?? [])])],
        };
    },

    /** Require a listed reason and an optional time for each field with the time of a reason. */
    requireTimes(object: ObjectType): void {
        for (const [name, { reasons = {}, times = {} }] of Object.entries(
            object.controlled.conditions,
        )) {
            for (const [reason, property] of Object.entries(times)) {
                // refuse a reason without a text
                if (!Object.hasOwn(reasons, reason)) {
                    throw new TypeError(
                        `reason '${reason}' of '${object.name}.${name}' is invalid: must be listed`,
                    );
                }

                // refuse another field
                const field = object.fields[property];
                if (field?.type !== "time" || field.required) {
                    throw new TypeError(
                        `field '${property}' of '${object.name}' is invalid: must be an optional time`,
                    );
                }
            }
        }
    },

    /** Require valid revisions and generations. */
    checks(name: string): Check[] {
        return [
            check(`${name}_revision`, { revision: { gte: 1 } }),
            check(`${name}_generation`, { generation: { gte: 1 } }),
        ];
    },

    /** Build the status update for a condition's report on a controlled target. */
    observeChanges,

    /** Record a controller's decision on its target's condition at a generation. */
    observe: controlledMethod
        .mutation({
            permission: "control",
            isAudited: false,
            input: Report.extend({
                /** The desired generation the decision is at. */
                observedGeneration: schema.number().int().min(0),
                /** The condition decided: its controller's or method's name. */
                condition: schema.string().min(1),
            }),
        })
        .handle(async (context) =>
            context.updateStatus(observeChanges(context, context.target, context.input)),
        ),

    /** Release a deleted record as one of its finalizers, removing it once all released it. */
    finalize: controlledMethod
        .mutation({
            permission: "control",
            input: schema.object({
                /** The finalizer releasing the record. */
                finalizer: schema.string().min(1),
            }),
            output: schema.object({}),
        })
        .handle(async (context) => {
            // require a requested deletion
            const { target, object } = context;
            const { finalizer } = context.input;
            if (target.deletedAt === null) {
                throw ObjectError.of(
                    "DELETION_BLOCKED",
                    `cannot finish deleting ${object.name}: not being deleted`,
                );
            }
            // refuse a finalizer the type does not declare
            else if (!object.finalizers.includes(finalizer)) {
                throw ObjectError.of(
                    "OBSERVATION_INVALID",
                    `finalizer '${finalizer}' is invalid: must be a finalizer of ${object.name}`,
                );
            }

            // remove the record once every finalizer released it, else record the release
            const released = [...new Set([...target.released, finalizer])];
            if (object.finalizers.every((each) => released.includes(each))) {
                await context.remove();
            } else {
                await context.updateStatus({ released });
            }

            return {};
        }),

    /** Accept a plan digest for the controller to apply once it plans the same steps again. */
    approvePlan: approvalMethod
        .mutation({
            permission: "approve",
            visibility: "installation",
            input: schema.object({
                /** The digest of the approved plan. */
                plan: Digest,
            }),
        })
        .handle((context) => context.update({ approvedPlan: context.input.plan })),
};

/** Declare the desired generation, the conditions and the finalizers' releases. */
function controlledColumns() {
    return {
        /** The desired state's generation. */
        generation: integer("generation").notNull().default(1),
        /** The conditions, by name. */
        conditions: json("conditions", CONDITIONS).notNull().default({}),
        /** The finalizers that released the deleted record, empty before its deletion. */
        released: json("released", schema.array(schema.string())).notNull().default([]),
    };
}

/** The columns of a record a controller reconciles. */
export type ControlledColumns = ReturnType<typeof controlledColumns>;

/** Declare the waiting plan and the accepted plan digest. */
function approvalColumns() {
    return {
        /** The plan waiting for approval, absent once applied. */
        plan: json("plan", Plan),
        /** The digest of the accepted plan, applied once the controller plans it again. */
        approvedPlan: text("approved_plan"),
    };
}

/** The columns of a controlled record whose risky plans wait for approval. */
export type ApprovalColumns = ReturnType<typeof approvalColumns>;
