import type { Crypto } from "@destack/environment";
import {
    canonicalize,
    compareJsonSchemas,
    Digest,
    schema,
    type JsonSchema,
    Version,
} from "@destack/schema";
import { type PackageVersion, type DeclarationDescription } from "@destack/package";
import { type PlanProblem, ResourceError, unreachablePlan } from "../error/error.ts";
import { Address } from "./address.ts";

/** The risks of steps, from least to most consequential, granting access above any data change. */
export const RISKS = [
    "safe",
    "fallible",
    "backward-incompatible",
    "destructive",
    "privileged",
] as const;

/** How consequential a step is, from least to most. */
export const Risk = schema.enum(RISKS);
/** How consequential a step is, from least to most. */
export type Risk = schema.Infer<typeof Risk>;

/** What a step does to its target, as Terraform's plan actions are. */
export const StepKind = schema.enum([
    "create",
    "update",
    "delete",
    "replace",
    "rename",
    "convert",
    "restore",
    "grant",
]);
/** What a step does to its target. */
export type StepKind = schema.Infer<typeof StepKind>;

/** One change a plan makes, as reviewers see it. */
export const Step = schema.object({
    /** What the step does. */
    action: StepKind,
    /** The changed target. */
    target: Address,
    /** How consequential the step is. */
    risk: Risk,
    /** A readable summary, such as "add column priority". */
    detail: schema.string().min(1),
    /** Each changed field's current and planned value. */
    fields: schema
        .record(schema.string(), schema.object({ before: schema.json(), after: schema.json() }))
        .exactOptional(),
});
/** One change a plan makes, as reviewers see it. */
export type Step = schema.Infer<typeof Step>;

/** The changes one review covers, in application order. */
export interface Plan<Change extends Step = Step> {
    /** The steps in application order. */
    readonly steps: Change[];
    /** Why the plan stops before later steps. */
    readonly deferred?: string;
}

/** The changes one review covers. */
export const Plan = Object.assign(
    schema.object({
        /** The steps in application order. */
        steps: schema.array(Step),
        /** Why the plan stops before later steps. */
        deferred: schema.string().min(1).exactOptional(),
    }),
    { classify, needsApproval, isApproved, join, digest: digestSteps, of: planOf },
);

/** Which readers must accept a changed schema. */
export type Compatibility = "backward" | "forward";

/** Compare two releases' entries of one declaration. */
export type Comparator = (before: ReleaseEntry, after: ReleaseEntry) => Plan;

/** A release's entry of a declaration: its description and the release declaring it. */
export interface ReleaseEntry {
    /** The description. */
    readonly description: DeclarationDescription["description"];
    /** The symbol's package at the release declaring it. */
    readonly symbol: { readonly package: PackageVersion };
}

/** A schema change between two releases of a declaration. */
export interface SchemaChange {
    /** The changed target, such as a setting's value. */
    readonly target: Address;
    /** The earlier release's schema. */
    readonly before: JsonSchema;
    /** The later release's schema. */
    readonly after: JsonSchema;
    /** The later release. */
    readonly release: Version;
    /** Which readers must accept the change. */
    readonly compatibility: Compatibility;
    /** Whether the later release declares a conversion from earlier values. */
    readonly isConverted: boolean;
}

/** Classify a plan by its most consequential step, safe when empty. */
function classify(plan: Plan): Risk {
    return plan.steps.reduce<Risk>(
        (highest, next) =>
            Risk.options.indexOf(next.risk) > Risk.options.indexOf(highest) ? next.risk : highest,
        "safe",
    );
}

/** Decide whether a plan waits for approval: it loses content or grants access. */
function needsApproval(plan: Plan): boolean {
    return plan.steps.some((step) => step.risk === "destructive" || step.risk === "privileged");
}

/** Decide whether an approval covers a plan: the approved plan, or some of its steps. */
async function isApproved(
    plan: Plan,
    approval: { readonly plan: Plan | null; readonly approvedPlan: string | null },
    crypto: Pick<Crypto, "digest">,
): Promise<boolean> {
    // accept the approved plan itself
    const { plan: reviewed, approvedPlan } = approval;
    if (approvedPlan === (await digestSteps(plan, crypto))) {
        return true;
    }
    // require the stored plan to be the approved one
    else if (reviewed === null || approvedPlan !== (await digestSteps(reviewed, crypto))) {
        return false;
    }

    // require each step among the approved ones
    const approved = new Set(reviewed.steps.map((step) => canonicalize(step)));

    return plan.steps.every((step) => approved.has(canonicalize(step)));
}

/** Join plans in order, collecting every problem into one unreachable plan. */
function join(plans: readonly (() => Plan)[]): Plan {
    // run each plan, keeping its steps or its problems
    const steps: Step[] = [];
    const problems: PlanProblem[] = [];
    for (const plan of plans) {
        try {
            steps.push(...plan().steps);
        } catch (error) {
            if (!ResourceError.is(error, "PLAN_BLOCKED")) {
                throw error;
            }
            problems.push(...error.data.problems);
        }
    }
    if (problems.length > 0) {
        throw unreachablePlan(problems);
    }

    return { steps };
}

/** Digest a plan's reviewed steps, so an apply can require the plan a review saw. */
function digestSteps(plan: Plan, crypto: Pick<Crypto, "digest">): Promise<Digest> {
    return Digest.json(
        plan.steps.map((step) => ({
            action: step.action,
            risk: step.risk,
            target: step.target,
            detail: step.detail,
            ...(step.fields === undefined ? {} : { fields: step.fields }),
        })),
        crypto,
    );
}

/** Plan a schema change, safe when it stays compatible. */
function planOf(change: SchemaChange): Plan {
    // compare the accepted values and keep an unchanged schema out of the plan
    const { target, release, compatibility } = change;
    const compared = compareJsonSchemas(change.before, change.after);
    const isCompatible =
        compared === "same" || compared === (compatibility === "backward" ? "wider" : "narrower");
    if (compared === "same") {
        return { steps: [] };
    }

    // accept a compatible change as safe
    if (isCompatible) {
        return {
            steps: [{ action: "update", target, risk: "safe", detail: `${compared} values` }],
        };
    }
    // convert earlier values for newer readers
    else if (compatibility === "backward" && change.isConverted) {
        const detail = `convert values to ${release}`;

        return { steps: [{ action: "convert", target, risk: "fallible", detail }] };
    }
    // require a conversion the release lacks
    else if (compatibility === "backward") {
        throw unreachablePlan([{ target, detail: `declare a conversion for ${release}` }]);
    }
    // keep earlier releases serving their readers
    else {
        const detail = `${compared} values: earlier readers stay on their release`;

        return { steps: [{ action: "update", target, risk: "backward-incompatible", detail }] };
    }
}
