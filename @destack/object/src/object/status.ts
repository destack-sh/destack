import { canonicalize, schema } from "@destack/schema";
import type { SelectRecord } from "@destack/db";
import type { ObjectReference } from "@destack/sync";
import type { ObjectCall, ObjectType } from "./object.ts";

/** The reason of a controlled record whose plan waits for approval. */
export const AWAITING_APPROVAL = "AwaitingApproval";

/** How far a controlled record is with its latest change, as kstatus reads a resource. */
export type Progress = "current" | "waiting" | "approval" | "failed";

/** A judgment of whether something holds, such as an entitlement allowing a use, and why. */
export const Decision = schema.object({
    /** Whether it holds, or is not established yet. */
    status: schema.enum(["true", "false", "unknown"]),
    /** The machine-readable explanation. */
    reason: schema.string().min(1),
    /** The human-readable explanation. */
    message: schema.string(),
});
/** A judgment of whether something holds, and why. */
export type Decision = schema.Infer<typeof Decision>;

/** One reporter's judgment of a record: why it is not current, at which generation. */
export const Condition = Object.assign(
    schema.object({
        /** Why the record is not current, as this reporter judged it, null for nothing. */
        reason: schema.string().min(1).nullable(),
        /** The reason's human-readable text, empty without a reason. */
        message: schema.string(),
        /** The desired generation the reporter judged. */
        observedGeneration: schema.number().int().min(0),
    }),
    {
        /** Pick the reason a record shows: a failure first, then approval, then a wait. */
        summary(
            conditions: Readonly<Record<string, Condition>>,
            waiting: readonly string[],
        ): Pick<Status, "reason" | "message" | "observedGeneration"> {
            // rank each judged reason, the reporters in name order within a rank
            const rank = (reason: string) =>
                reason === AWAITING_APPROVAL ? 1 : waiting.includes(reason) ? 2 : 0;
            const judged = Object.entries(conditions)
                .toSorted(([left], [right]) => left.localeCompare(right))
                .map(([, condition]) => condition);
            const [shown] = judged
                .filter((each) => each.reason !== null)
                .toSorted((left, right) => rank(left.reason ?? "") - rank(right.reason ?? ""));
            const observedGeneration = Math.max(
                0,
                ...judged.map((each) => each.observedGeneration),
            );

            return {
                reason: shown?.reason ?? null,
                message: shown?.message ?? "",
                observedGeneration,
            };
        },
    },
);
/** One reporter's judgment of a record. */
export type Condition = schema.Infer<typeof Condition>;

/** A controller's report on one record: why it is not current, whether it synced, its fields. */
const observation = schema.object({
    /** Why the record is not current, null once nothing holds it back, unchanged when absent. */
    reason: schema.string().min(1).nullable().exactOptional(),
    /** The reason's human-readable text, empty without a reason. */
    message: schema.string().exactOptional(),
    /** Whether the controller reconciled the generation to the end. */
    isSynced: schema.boolean().exactOptional(),
    /** The observed fields the controller writes. */
    fields: schema.jsonObject().exactOptional(),
});

/** A controller's report on one record, and how a store records it. */
export const Observation = Object.assign(observation, {
    /** Describe the call recording an observation of a row at its current generation. */
    call<Type extends ObjectType>(
        object: Type,
        row: ControlledRecord,
        report: Observation,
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

    /** Report whether a record already has a reporter's observation at its current generation. */
    isRecorded(record: ControlledRecord, report: Observation, condition: string): boolean {
        // compare the reporter's own reason, the synced generation and the fields the report names
        const judged = record.conditions[condition];
        const isJudged =
            report.reason === undefined ||
            (judged !== undefined &&
                judged.observedGeneration === record.generation &&
                judged.reason === report.reason &&
                judged.message === (report.message ?? ""));
        const isSynced = report.isSynced !== true || record.syncedGeneration === record.generation;
        const isWritten = Object.entries(report.fields ?? {}).every(
            ([name, value]) => canonicalize(record[name] ?? null) === canonicalize(value ?? null),
        );

        return isJudged && isSynced && isWritten;
    },
});
/** A controller's report on one record, its fields typed as the controller writes them. */
export type Observation = Omit<schema.Infer<typeof observation>, "fields"> & {
    /** The observed fields the controller writes. */
    readonly fields?: Readonly<Record<string, unknown>>;
};

/** The status of a controlled record: its generations, and why it is not current. */
export interface Status {
    /** The desired generation. */
    readonly generation: number;
    /** The latest generation a controller reconciled to the end, zero before the first. */
    readonly syncedGeneration: number;
    /** The latest generation a reporter judged, zero before the first judgment. */
    readonly observedGeneration: number;
    /** Why the record is not current, as its conditions sum up, null for none. */
    readonly reason: string | null;
    /** The reason's human-readable text, empty without a reason. */
    readonly message: string;
    /** Each reporter's judgment, by the condition it reports. */
    readonly conditions: Readonly<Record<string, Condition>>;
}

/** A record of a controlled type: its identity, its status and its other fields. */
export type ControlledRecord = Status &
    Pick<ObjectReference, "scope" | "id"> &
    Readonly<Record<string, unknown>>;

/** How far controlled records are with their latest change. */
export const Status = {
    /** Read how far a record is, from its generations and its type's waiting reasons. */
    progress(status: Omit<Status, "conditions">, waiting: readonly string[]): Progress {
        // wait until the latest change is judged
        if (status.observedGeneration < status.generation) {
            return "waiting";
        }
        // wait on a person approving its plan
        else if (status.reason === AWAITING_APPROVAL) {
            return "approval";
        }
        // wait on what a declared waiting reason names
        else if (status.reason !== null && waiting.includes(status.reason)) {
            return "waiting";
        }
        // fail on any other reason, which a failed pass recorded by its error's reason
        else if (status.reason !== null) {
            return "failed";
        }
        // end once reconciled at the latest change
        else if (status.syncedGeneration === status.generation) {
            return "current";
        }
        // wait on the pass reconciling it
        else {
            return "waiting";
        }
    },
};
