import { canonicalize, schema } from "@destack/schema";
import type { Call, ObjectReference } from "@destack/sync";
import type { ObjectType } from "./object.ts";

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
    call(object: ObjectType, row: ControlledRecord, report: Observation): Call {
        return object.call("observe", {
            ...object.target({ scope: row.scope, id: row.id }),
            observedGeneration: row.generation,
            ...report,
        });
    },

    /** Report whether a record already has an observation at its current generation. */
    isRecorded(record: ControlledRecord, report: Observation): boolean {
        // compare the reason, the synced generation and the fields the report names
        const isJudged =
            report.reason === undefined ||
            (record.observedGeneration === record.generation &&
                record.reason === report.reason &&
                record.message === (report.message ?? ""));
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
    /** The generation the reason was judged at, zero before the first judgment. */
    readonly observedGeneration: number;
    /** Why the record is not current: a waiting reason, approval or a failure, null for none. */
    readonly reason: string | null;
    /** The reason's human-readable text, empty without a reason. */
    readonly message: string;
}

/** A record of a controlled type: its identity, its status and its other fields. */
export type ControlledRecord = Status &
    Pick<ObjectReference, "scope" | "id"> &
    Readonly<Record<string, unknown>>;

/** How far controlled records are with their latest change. */
export const Status = {
    /** Read how far a record is, from its generations and its type's waiting reasons. */
    progress(status: Status, waiting: readonly string[]): Progress {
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
