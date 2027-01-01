import { type Identifier, Instant, schema } from "@destack/schema";
import type { InboxEntry } from "../notification/inbox.ts";
import type { Notice } from "../object/notice.ts";
import type { Settings } from "./settings.ts";

/** The reasons a destination skips a notification's occurrence. */
export const SKIP_REASONS = ["read", "unaddressed", "preference"] as const;

/** Why a destination skips a notification's occurrence. */
export type SkipReason = (typeof SKIP_REASONS)[number];

/** What a decision reads of an inbox entry. */
export type DecisionEntry = Pick<InboxEntry, "isUnread"> & {
    /** The person's snooze of it. */
    readonly notification: Pick<InboxEntry["notification"], "snoozedUntil">;
    /** Who declared it, its name, when it last occurred, and how it interrupts. */
    readonly notice: Pick<
        Notice,
        "host" | "packageId" | "name" | "scope" | "reason" | "occurredAt" | "interruption"
    >;
};

/** What a destination does with a notification's occurrence now. */
export const Decision = schema.discriminatedUnion("action", [
    schema.object({
        /** Send it now. */
        action: schema.literal("send"),
    }),
    schema.object({
        /** Decide again later. */
        action: schema.literal("defer"),
        /** When to decide again. */
        until: Instant,
    }),
    schema.object({
        /** Send it in a scheduled summary. */
        action: schema.literal("summarize"),
        /** When the summary goes out. */
        at: Instant,
    }),
    schema.object({
        /** Send nothing. */
        action: schema.literal("skip"),
        /** Why. */
        reason: schema.enum(SKIP_REASONS),
    }),
]);

/** What a destination does with a notification's occurrence now. */
export type Decision = schema.Infer<typeof Decision>;

/** What a recipient decides from. */
export interface DecisionContext {
    /** The inbox entry with its notice. */
    readonly entry: DecisionEntry;
    /** The person's settings for the notice. */
    readonly settings: Settings;
    /** The summary going out now, absent outside one. */
    readonly summaryAt?: number;
    /** The devices the person uses now. */
    readonly active?: readonly Identifier<"client">[];
    /** The time of the decision. */
    readonly now: number;
}
