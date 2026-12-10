import { binary, defineTable, text, textEnum } from "@destack/db";
import type { CallErrorCode } from "@destack/error";
import { RetryPolicy } from "@destack/environment";
import { OtlpSignal } from "@destack/telemetry/otlp";

/** How a device retries sending its stored telemetry, as the outbox retries its pushes. */
export const OTLP_DELIVERY_RETRY = RetryPolicy.of({ maximumInterval: 60_000 });

/** The codes of a malformed export, which no retry fixes. */
export const REFUSED_EXPORT_CODES: ReadonlySet<CallErrorCode> = new Set<CallErrorCode>([
    "BAD_REQUEST",
    "PAYLOAD_TOO_LARGE",
    "UNSUPPORTED_MEDIA_TYPE",
    "UNPROCESSABLE_CONTENT",
]);

/** An OTLP/JSON export request a device stores until its origin takes it. */
export const otlpExport = defineTable("otlp_export", {
    /** The export, a UUIDv7 that orders the exports by age. */
    id: text("id").primaryKey(),
    /** The signal it exports. */
    signal: textEnum("signal", OtlpSignal.all).notNull(),
    /** The request's OTLP/JSON body, gzip-compressed. */
    body: binary("body").notNull(),
});
