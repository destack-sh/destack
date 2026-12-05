import { check, integer, json, Table, TABLE, text, type Check, textEnum } from "@destack/db";
import { Plan, RISKS } from "@destack/resource";
import { Digest, schema } from "@destack/schema";
import { STATE_ATTRIBUTE } from "@destack/environment";
import { t } from "@destack/locale";
import { Recoverable } from "./recoverable.ts";
import { derivePermissions, type TraitBehavior, callableTrait } from "./trait.ts";
import { ObjectError } from "../error/error.ts";
import { MethodBuilder } from "../method/builder.ts";
import { Condition, Observation } from "../object/status.ts";
import type { TraitTable } from "../object/table.ts";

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
        /** The reasons a record waits on something outside its controller. */
        waiting: schema.array(schema.string().min(1)).exactOptional(),
        /** Whether plans at the space's approval risk wait for an approver. */
        approval: schema.literal(true).exactOptional(),
    }),
]);

/** How a controller reconciles records: the reasons they wait on, and whether risky plans wait. */
export type ControlledDefinition =
    | true
    | {
          /** The reasons a record waits on outside its controller, such as its resources. */
          readonly waiting?: readonly string[];
          /** Whether plans at the space's approval risk wait for an approver. */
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
    fields: () => Recoverable.fields,
    columns: (options) => ({
        ...Controlled.columns(),
        ...Recoverable.columns(),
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
};

/** Reconcile records with a controller. */
export const controlled = callableTrait("controlled", controlledTrait, true);

/** The columns, checks and methods of records a controller reconciles. */
export const Controlled = {
    /** Declare the desired generation and the controllers' observations. */
    columns: controlledColumns,

    /** Declare the approval threshold, the waiting plan and the accepted plan digest. */
    approvalColumns: approvalColumns,

    /** Report whether a definition's risky plans wait for approval. */
    isApproving(definition: ControlledDefinition): boolean {
        return definition !== true && definition.approval === true;
    },

    /** List the reasons the records wait on, as a type's trait options declare them. */
    waiting(options: unknown): readonly string[] {
        const definition = controlledDefinition.parse(options);

        return definition === true ? [] : (definition.waiting ?? []);
    },

    /** Require valid revisions and generations. */
    checks(name: string): Check[] {
        return [
            check(`${name}_revision`, { revision: { gte: 1 } }),
            check(`${name}_generation`, { generation: { gte: 1 } }),
        ];
    },

    /** Record a controller's judgment of its target at the generation it evaluated. */
    observe: controlledMethod
        .mutation({
            title: t.context("action")`Observe`,
            permission: "control",
            input: Observation.extend({
                /** The desired generation the controller evaluated. */
                observedGeneration: schema.number().int().min(0),
                /** The condition the reporter judges, its controller's or method's name. */
                condition: schema.string().min(1),
            }),
        })
        .handle(async (context) => {
            // refuse an observation of a generation the record has not arrived at, or of a field it lacks
            const { observedGeneration, condition, reason, message, isSynced, fields } =
                context.input;
            const known = new Set(context.object.table[TABLE].fields);
            const unknown = Object.keys(fields ?? {}).find((name) => !known.has(name));
            if (observedGeneration > context.target.generation) {
                throw ObjectError.of(
                    "GENERATION_CONFLICT",
                    `cannot reconcile ${context.object.name} at generation '${observedGeneration}': at '${context.target.generation}'`,
                );
            }
            // refuse a field the object lacks, which writing would drop
            else if (unknown !== undefined) {
                throw ObjectError.of(
                    "OBSERVATION_INVALID",
                    `field '${unknown}' is invalid: must be a field of ${context.object.name}`,
                );
            }

            // judge the given reason, or clear the reporter's older reason on a sync without one
            const { target } = context;
            const previous = target.conditions[condition];
            const judgedAt = previous?.observedGeneration ?? 0;
            const judged =
                reason !== undefined
                    ? { reason, message: message ?? "" }
                    : isSynced === true && judgedAt < observedGeneration
                      ? { reason: null, message: "" }
                      : undefined;

            // replace the reporter's own condition only, then show the reason they sum to
            const isJudged = judged !== undefined && observedGeneration >= judgedAt;
            const conditions = isJudged
                ? { ...target.conditions, [condition]: { ...judged, observedGeneration } }
                : target.conditions;
            const summary = isJudged
                ? { ...Condition.summary(conditions, context.object.waiting), conditions }
                : {};

            // log the observation as a change of the record's state
            const { name, version } = context.object.package;
            context.environment.telemetry.loggers.getLogger(name, version).emit({
                eventName: "destack.status.observed",
                timestamp: context.environment.clock.now(),
                attributes: {
                    [STATE_ATTRIBUTE]: `${context.object.name} ${target.scope}/${target.id}`,
                    "destack.status.generation": observedGeneration,
                    "destack.status.condition": condition,
                    "destack.status.reason": reason ?? "",
                    "destack.status.message": message ?? "",
                    "destack.status.synced": isSynced === true,
                    "destack.status.fields": Object.keys(fields ?? {}).join(","),
                },
            });

            // write the observed state, advancing the synced generation on a synced observation
            return context.updateStatus({
                ...Table.parse(context.object.table, fields ?? {}),
                ...summary,
                syncedGeneration:
                    isSynced === true
                        ? Math.max(target.syncedGeneration, observedGeneration)
                        : target.syncedGeneration,
            });
        }),

    /** Remove a record with a requested deletion after its controller finishes. */
    finalize: controlledMethod
        .mutation({
            title: t.context("action")`Finalize`,
            permission: "control",
            output: schema.object({}),
        })
        .handle(async (context) => {
            // require a requested deletion
            if (context.target.deletedAt === null) {
                throw ObjectError.of(
                    "DELETION_BLOCKED",
                    `cannot finish deleting ${context.object.name}: not being deleted`,
                );
            }

            // delete at the loaded revision
            await context.remove();

            return {};
        }),

    /** Accept a plan digest for the controller to apply once it plans the same steps again. */
    approvePlan: approvalMethod
        .mutation({
            title: t.context("action")`Approve plan`,
            permission: "approve",
            visibility: "installation",
            input: schema.object({
                /** The digest of the approved plan. */
                plan: Digest,
            }),
        })
        .handle((context) => context.update({ approvedPlan: context.input.plan })),
};

/** Declare the desired generation and the controllers' observations. */
function controlledColumns() {
    return {
        /** The desired state's generation. */
        generation: integer("generation").notNull().default(1),
        /** The latest desired generation a controller synced, zero before its first sync. */
        syncedGeneration: integer("synced_generation").notNull().default(0),
        /** The latest generation a reporter judged, zero before the first. */
        observedGeneration: integer("observed_generation").notNull().default(0),
        /** Why the record is not current, as its conditions sum up, absent for none. */
        reason: text("reason"),
        /** The reason's human-readable text, empty without a reason. */
        message: text("message").notNull().default(""),
        /** Each reporter's judgment, by the condition it reports, which the reason sums up. */
        conditions: json("conditions", schema.record(schema.string(), Condition))
            .notNull()
            .default({}),
    };
}

/** The columns of a record a controller reconciles. */
export type ControlledColumns = ReturnType<typeof controlledColumns>;

/** Declare the approval threshold, the waiting plan and the accepted plan digest. */
function approvalColumns() {
    return {
        /** The least plan risk that waits for approval, absent until the owner sets it. */
        approval: textEnum("approval", RISKS),
        /** The plan waiting for approval, absent once applied. */
        plan: json("plan", Plan),
        /** The digest of the accepted plan, applied once the controller plans it again. */
        approvedPlan: text("approved_plan"),
    };
}

/** The columns of a controlled record whose risky plans wait for approval. */
export type ApprovalColumns = ReturnType<typeof approvalColumns>;
