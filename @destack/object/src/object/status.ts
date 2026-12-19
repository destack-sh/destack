import { canonicalize, schema } from "@destack/schema";
import type { SelectRecord } from "@destack/db";
import type { ObjectReference } from "@destack/sync";
import type { ObjectCall, ObjectType } from "./object.ts";

/** The reason of a controlled record whose plan waits for approval. */
export const AWAITING_APPROVAL = "AwaitingApproval";

/** The reason of a condition that reconciled a record's generation to the end. */
export const SYNCED = "Synced";

/** Whether a controlled record claims its names. */
export const CLAIMED_CONDITION = "claimed";

/** How far a controlled record is with its latest change, as kstatus reads a resource. */
export const Progress = schema.enum(["current", "waiting", "stalled", "failed"]);
/** How far a controlled record is with its latest change. */
export type Progress = schema.Infer<typeof Progress>;

/** The progress values from worst to best, which rank the conditions of a record. */
const PROGRESS_RANK: readonly Progress[] = ["failed", "stalled", "waiting", "current"];

/** A decision on whether a condition is true, such as an entitlement allowing a use, and why. */
export const Decision = schema.object({
    /** Whether it is true, false, or not established yet. */
    status: schema.enum(["true", "false", "unknown"]),
    /** The machine-readable explanation. */
    reason: schema.string().min(1),
    /** The human-readable explanation. */
    message: schema.string(),
});
/** A decision on whether a condition is true, and why. */
export type Decision = schema.Infer<typeof Decision>;

/** One part of a record's status, decided at a desired generation, as a Kubernetes condition. */
export const Condition = Object.assign(
    Decision.extend({
        /** The desired generation it was decided at. */
        observedGeneration: schema.number().int().min(0),
        /** When the status or the reason last changed, in UTC epoch milliseconds. */
        changedAt: schema.number().int(),
    }),
    {
        /** Build a condition from a decision, keeping changedAt while status and reason match. */
        of(
            previous: Condition | undefined,
            decision: Decision,
            observedGeneration: number,
            now: number,
        ): Condition {
            const isChanged =
                previous === undefined ||
                previous.status !== decision.status ||
                previous.reason !== decision.reason;

            return {
                ...decision,
                observedGeneration,
                changedAt: isChanged ? now : previous.changedAt,
            };
        },
    },
);
/** One part of a record's status, decided at a desired generation. */
export type Condition = schema.Infer<typeof Condition>;

/** A controller's report on one record: its condition's decision, and the observed fields. */
const reportSchema = schema.object({
    /** The decision of the controller's condition, unchanged when absent. */
    decision: Decision.exactOptional(),
    /** The observed fields the controller writes. */
    fields: schema.jsonObject().exactOptional(),
});

/** A controller's report on one record, and how a store records it. */
export const Report = Object.assign(reportSchema, {
    /** Describe the call recording a report under a condition at the row's current generation. */
    call<Type extends ObjectType>(
        object: Type,
        row: ControlledRecord,
        report: Report,
        condition: string,
    ): ObjectCall<Type, SelectRecord<Type["table"]>> {
        // describe the observe call every controlled type takes
        const controlled: ObjectType = object;
        const call = controlled.call("observe", {
            ...controlled.target({ scope: row.scope, id: row.id }),
            observedGeneration: row.generation,
            condition,
            ...report,
        });

        // oxlint-disable-next-line typescript/consistent-type-assertions, typescript/no-unsafe-type-assertion -- the controlled trait's observe returns the observed record
        return call as ObjectCall<Type, SelectRecord<Type["table"]>>;
    },

    /** Report whether a record already has a report under a condition at its current generation. */
    isRecorded(record: ControlledRecord, report: Report, condition: string): boolean {
        // compare the condition's decision at the generation and the fields the report writes
        const observed = record.conditions[condition];
        const { decision } = report;
        const isDecided =
            decision === undefined ||
            (observed !== undefined &&
                observed.observedGeneration === record.generation &&
                observed.status === decision.status &&
                observed.reason === decision.reason &&
                observed.message === decision.message);
        const isWritten = Object.entries(report.fields ?? {}).every(
            ([name, value]) => canonicalize(record[name] ?? null) === canonicalize(value ?? null),
        );

        return isDecided && isWritten;
    },
});
/** A controller's report on one record, its fields typed as the controller writes them. */
export type Report = Omit<schema.Infer<typeof reportSchema>, "fields"> & {
    /** The observed fields the controller writes. */
    readonly fields?: Readonly<Record<string, unknown>>;
};

/** The status of a controlled record: its desired generation and its conditions. */
export interface Status {
    /** The desired generation. */
    readonly generation: number;
    /** The conditions, by name. */
    readonly conditions: Readonly<Record<string, Condition>>;
}

/** A record of a controlled type: its identity, its status and its other fields. */
export type ControlledRecord = Status &
    Pick<ObjectReference, "scope" | "id"> &
    Readonly<Record<string, unknown>>;

/** How far one condition of a record is: its name, its progress, and the condition once decided. */
export const Standing = schema.object({
    /** The condition's name. */
    name: schema.string().min(1),
    /** How far the condition is with the record's latest change. */
    progress: Progress,
    /** The condition decided at the latest generation, null before then. */
    condition: Condition.nullable(),
});
/** How far one condition of a record is. */
export type Standing = schema.Infer<typeof Standing>;

/** How far controlled records are with their latest change. */
export const Status = {
    /** Read how far a record is: its worst condition's progress, current with none behind. */
    progress(status: Status, declared: readonly string[], stalls: readonly string[]): Progress {
        return Status.cause(status, declared, stalls)?.progress ?? "current";
    },

    /** Find the worst condition keeping a record from current, the first declared among equals. */
    cause(status: Status, declared: readonly string[], stalls: readonly string[]): Standing | null {
        const [worst] = Status.standings(status, declared, stalls)
            .filter((standing) => standing.progress !== "current")
            .toSorted(
                (left, right) =>
                    PROGRESS_RANK.indexOf(left.progress) - PROGRESS_RANK.indexOf(right.progress),
            );

        return worst ?? null;
    },

    /** List each condition's standing: the declared ones, then others at the latest generation. */
    standings(status: Status, declared: readonly string[], stalls: readonly string[]): Standing[] {
        // take each declared condition, which must be decided at every generation
        const required = declared.map((name) => {
            // drop a condition decided before the latest generation
            const found = status.conditions[name] ?? null;
            const condition =
                found === null || found.observedGeneration < status.generation ? null : found;
            const progress = condition === null ? "waiting" : Status.rank(condition, stalls);

            return { name, progress, condition };
        });

        // take the others, such as a claim, only where decided at the latest generation
        const others = Object.entries(status.conditions)
            .filter(
                ([name, condition]) =>
                    !declared.includes(name) && condition.observedGeneration === status.generation,
            )
            .toSorted(([left], [right]) => left.localeCompare(right))
            .map(([name, condition]) => ({
                name,
                progress: Status.rank(condition, stalls),
                condition,
            }));

        return [...required, ...others];
    },

    /** Rank a decision at the latest generation by its status and reason. */
    rank(decision: Decision, stalls: readonly string[]): Progress {
        // fail on a false decision
        if (decision.status === "false") {
            return "failed";
        }
        // stall on what only a person ends
        else if (decision.status === "unknown" && stalls.includes(decision.reason)) {
            return "stalled";
        }
        // wait on what the controller has not established yet
        else if (decision.status === "unknown") {
            return "waiting";
        }
        // end once true
        else {
            return "current";
        }
    },
};
