import { Instant, schema, Timing } from "@destack/schema";
import { WorkflowError } from "../error/index.ts";

/** How a schedule trigger's runs may overlap, as a Kubernetes CronJob's concurrency policy. */
export const CONCURRENCIES = ["allow", "forbid", "replace"] as const;

/** The shape of a schedule a trigger fires on. */
const scheduleOnSchema = schema.object({
    /** When the occurrences fall. */
    timing: Timing,
    /** Whether occurrences may overlap. */
    concurrency: schema.enum(CONCURRENCIES),
    /** How late an occurrence may start, in milliseconds. */
    deadline: schema.number().int().nonnegative(),
});
/** A schedule a trigger fires on. */
export type ScheduleOn = schema.Infer<typeof scheduleOnSchema>;

/** A schedule a trigger fires on, and the check of its timing. */
export const ScheduleOn = Object.assign(scheduleOnSchema, {
    /** Require the schedule's timing to be valid, refused as the schedule's. */
    require(schedule: ScheduleOn): void {
        try {
            Timing.require(schedule.timing);
        } catch (error) {
            // refuse an invalid timing, other failures as they are
            if (!(error instanceof RangeError)) {
                throw error;
            }
            throw WorkflowError.of("TIMING_INVALID", error.message, { cause: error });
        }
    },
});

/** Why a schedule skipped an occurrence: missed, late, superseded, or overlapping a run. */
export const SCHEDULE_SKIP_REASONS = ["missed", "late", "superseded", "overlap"] as const;

/** A skipped occurrence of a schedule and why. */
export const ScheduleSkip = schema.object({
    /** The occurrence's time, in UTC epoch milliseconds. */
    at: Instant,
    /** Why it was skipped. */
    reason: schema.enum(SCHEDULE_SKIP_REASONS),
    /** The occurrences missed before it uncounted, absent when none. */
    earlier: schema
        .union([schema.number().int().positive(), schema.literal("many")])
        .exactOptional(),
});
/** A skipped occurrence of a schedule and why. */
export type ScheduleSkip = schema.Infer<typeof ScheduleSkip>;
